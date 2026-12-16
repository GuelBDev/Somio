//! Mobile queue over Sonora's own engines. Android owns the foreground/media session.
use crate::hub::Hub;
use anyhow::{Context as _, Result, bail};
use base64::Engine as _;
use music::{PlaybackConfig, PlaybackEvent, Player, Quality};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::sync::Mutex;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub provider: String,
    pub remote_id: String,
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: String,
    #[serde(default)]
    pub duration: f64,
    pub cover: Option<String>,
    #[serde(default)]
    pub native_downloaded: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct State {
    current: Option<Track>,
    queue_index: usize,
    playing: bool,
    buffering: bool,
    position: f64,
    duration: f64,
    error: Option<String>,
    generation: u64,
    external: bool,
    handoff: Option<usize>,
    #[serde(skip)]
    queue: Vec<Track>,
    #[serde(rename = "wantsPlay")]
    intent: bool,
    volume: f32,
    seek_serial: u64,
    seek_position: f64,
    #[serde(skip)]
    shuffle: bool,
    #[serde(skip)]
    repeat: String,
    #[serde(skip)]
    visited: HashSet<usize>,
    #[serde(skip)]
    sleep_at: Option<u64>,
}

pub struct Engine {
    hub: Arc<Hub>,
    state: Mutex<State>,
    player: Mutex<Option<(String, Arc<dyn Player>)>>,
    events: Mutex<Option<tokio::task::JoinHandle<()>>>,
    source: Mutex<Option<music::drm::NativeSource>>,
    nonce: AtomicU64,
    vault: Arc<music::vault::Vault>,
}

impl Engine {
    pub fn new(hub: Arc<Hub>, private: &Path) -> Arc<Self> {
        let vault = Arc::new(music::vault::Vault::new(
            private.join("vault"),
            private.join("downloads"),
            512 * 1024 * 1024,
        ));
        Arc::new(Self {
            hub,
            state: Mutex::new(State {
                current: None,
                queue_index: 0,
                playing: false,
                buffering: false,
                position: 0.0,
                duration: 0.0,
                error: None,
                generation: 0,
                external: false,
                handoff: None,
                queue: Vec::new(),
                intent: false,
                shuffle: false,
                repeat: "none".into(),
                volume: 1.0,
                seek_serial: 0,
                seek_position: 0.0,
                visited: HashSet::new(),
                sleep_at: None,
            }),
            player: Mutex::new(None),
            events: Mutex::new(None),
            source: Mutex::new(None),
            nonce: AtomicU64::new(0),
            vault,
        })
    }

    fn config(&self, gain: f32) -> PlaybackConfig {
        PlaybackConfig {
            normalisation: true,
            gapless: true,
            position_interval: Duration::from_millis(500),
            gain,
            equalizer: music::equalizer::EqualizerWriter::new(
                false,
                music::equalizer::Curve::bands(&[]),
            )
            .reader(),
            transcode: Default::default(),
            quality: Quality::HiRes,
            meter: Default::default(),
            analyzer: Default::default(),
            vault: Some(self.vault.clone()),
        }
    }

    pub fn unlock(&self, key: &str) -> Result<()> {
        anyhow::ensure!(
            key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit()),
            "invalid vault key"
        );
        let key: Vec<u8> = (0..64)
            .step_by(2)
            .map(|i| u8::from_str_radix(&key[i..i + 2], 16).unwrap())
            .collect();
        self.vault.unlock(&key);
        Ok(())
    }

    pub async fn snapshot(&self) -> Value {
        json!(self.state.lock().await.clone())
    }

    /// Loads only after the platform has acquired a foreground audio session.
    fn load(
        self: &Arc<Self>,
        queue: Vec<Track>,
        index: usize,
        seamless: bool,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<()>> + Send + '_>> {
        Box::pin(async move {
            let track = queue.get(index).context("queue index is invalid")?.clone();
            let generation = self.nonce.fetch_add(1, Ordering::SeqCst) + 1;
            *self.source.lock().await = None;
            let gain;
            {
                let mut state = self.state.lock().await;
                gain = state.volume;
                state.current = Some(track.clone());
                state.queue = queue;
                state.queue_index = index;
                state.buffering = true;
                state.playing = false;
                state.position = 0.0;
                state.seek_position = 0.0;
                state.seek_serial = state.seek_serial.wrapping_add(1);
                state.duration = track.duration;
                state.error = None;
                state.generation = generation;
                state.intent = true;
                state.handoff = None;
                state.external = track.provider == "apple";
                state.visited.insert(index);
            }
            if !native_provider(&track.provider) {
                if let Some((_, p)) = self.player.lock().await.as_ref() {
                    p.pause();
                }
                let mut s = self.state.lock().await;
                s.handoff = Some(index);
                s.buffering = false;
                s.intent = false;
                return Ok(());
            }
            if track.provider == "apple" {
                if let Some((_, p)) = self.player.lock().await.take() {
                    p.pause();
                }
                if let Some(task) = self.events.lock().await.take() {
                    task.abort();
                }
                let session = self.hub.session("apple").await?;
                let source = music::drm::native_source(
                    session.api.as_ref(),
                    &track.remote_id,
                    Quality::High,
                )
                .await?;
                if generation != self.nonce.load(Ordering::SeqCst) {
                    return Ok(());
                }
                *self.source.lock().await = Some(source);
                return Ok(());
            }
            *self.source.lock().await = None;
            let mode = format!("{}:{}", track.provider, track.native_downloaded);
            let same = self
                .player
                .lock()
                .await
                .as_ref()
                .is_some_and(|(id, _)| id == &mode);
            if !same {
                if let Some((_, p)) = self.player.lock().await.take() {
                    p.pause();
                }
                if let Some(task) = self.events.lock().await.take() {
                    task.abort();
                }
                let factory = self
                    .hub
                    .playback(&track.provider, track.native_downloaded)
                    .await?;
                if generation != self.nonce.load(Ordering::SeqCst) {
                    return Ok(());
                }
                let (player, mut events) = factory.start(self.config(gain));
                let player: Arc<dyn Player> = Arc::from(player);
                *self.player.lock().await = Some((mode, player));
                let engine = self.clone();
                let provider = track.provider.clone();
                *self.events.lock().await = Some(tokio::spawn(async move {
                    while let Some(event) = events.next().await {
                        engine.event(&provider, event).await;
                    }
                }));
            }
            if generation != self.nonce.load(Ordering::SeqCst) {
                return Ok(());
            }
            let intent = self.state.lock().await.intent;
            if let Some((_, player)) = self.player.lock().await.as_ref() {
                if intent {
                    player.load(&track.remote_id, Duration::ZERO, seamless)?;
                } else {
                    player.load_paused_at(&track.remote_id, Duration::ZERO)?;
                }
                let s = self.state.lock().await;
                if !s.shuffle && s.repeat != "one" {
                    if let Some(next) = s
                        .queue
                        .get(index + 1)
                        .filter(|t| t.provider == track.provider)
                    {
                        let _ = player.preload(&next.remote_id, true);
                    }
                }
            }
            Ok(())
        })
    }

    async fn event(self: &Arc<Self>, provider: &str, event: PlaybackEvent) {
        let mut s = self.state.lock().await;
        let Some(track) = s.current.as_ref() else {
            return;
        };
        if track.provider != provider || event.id().is_some_and(|id| id != track.remote_id) {
            return;
        }
        match event {
            PlaybackEvent::Loading { at, .. } => {
                s.buffering = true;
                s.position = at.as_secs_f64();
            }
            PlaybackEvent::Playing { at, .. } => {
                s.playing = true;
                s.buffering = false;
                s.position = at.as_secs_f64();
                s.error = None;
            }
            PlaybackEvent::Paused { at, .. } => {
                s.playing = false;
                s.buffering = false;
                s.position = at.as_secs_f64();
            }
            PlaybackEvent::Position { at, .. } | PlaybackEvent::Seeked { at, .. } => {
                s.position = at.as_secs_f64()
            }
            PlaybackEvent::Length { duration, .. } => s.duration = duration.as_secs_f64(),
            PlaybackEvent::Ended { .. } => {
                s.playing = false;
                drop(s);
                let engine = self.clone();
                tokio::spawn(async move {
                    if let Err(e) = engine.advance(true, false).await {
                        engine.failure(&e).await;
                    }
                });
                return;
            }
            PlaybackEvent::OutputChanged => {
                let saved = s.clone();
                drop(s);
                let engine = self.clone();
                tokio::spawn(async move {
                    engine.player.lock().await.take();
                    if let Err(e) = engine.load(saved.queue, saved.queue_index, false).await {
                        engine.failure(&e).await;
                        return;
                    }
                    engine.seek(saved.position).await;
                    if !saved.intent {
                        engine.pause().await;
                    }
                });
                return;
            }
            PlaybackEvent::Unavailable { .. } => {
                s.error = Some("playback-error".into());
                s.playing = false;
                s.buffering = false;
            }
            PlaybackEvent::Throttled { .. } => {
                s.error = Some("rate-limited".into());
                s.playing = false;
                s.buffering = false;
            }
            PlaybackEvent::Refused => {
                s.error = Some("playback-elsewhere".into());
                s.playing = false;
                s.buffering = false;
            }
            PlaybackEvent::Gated => {
                s.error = Some("subscription-required".into());
                s.playing = false;
                s.buffering = false;
            }
            _ => {}
        }
    }

    async fn failure(&self, error: &anyhow::Error) {
        let mut s = self.state.lock().await;
        s.error = Some(crate::hub::fault(error).into());
        s.playing = false;
        s.buffering = false;
        s.intent = false;
    }

    async fn advance(self: &Arc<Self>, finished: bool, previous: bool) -> Result<()> {
        let mut s = self.state.lock().await;
        if s.queue.is_empty() {
            return Ok(());
        }
        let mut index = if previous {
            s.queue_index.saturating_sub(1)
        } else {
            s.queue_index + 1
        };
        if finished && s.repeat == "one" {
            index = s.queue_index;
        } else if s.shuffle && !previous {
            let remaining: Vec<_> = (0..s.queue.len())
                .filter(|i| !s.visited.contains(i))
                .collect();
            if let Some(i) = remaining
                .get((uuid::Uuid::new_v4().as_u128() % remaining.len().max(1) as u128) as usize)
            {
                index = *i;
            } else if s.repeat == "all" {
                s.visited.clear();
                index = (s.queue_index + 1) % s.queue.len();
            } else {
                drop(s);
                self.pause().await;
                return Ok(());
            }
        }
        if index >= s.queue.len() {
            if s.repeat == "all" {
                index = 0;
            } else {
                drop(s);
                self.pause().await;
                return Ok(());
            }
        }
        let queue = s.queue.clone();
        drop(s);
        self.load(queue, index, finished).await
    }

    async fn seek(&self, at: f64) {
        let mut s = self.state.lock().await;
        s.seek_serial = s.seek_serial.wrapping_add(1);
        s.seek_position = at;
        s.position = at;
        drop(s);
        if let Some((_, p)) = self.player.lock().await.as_ref() {
            p.seek(Duration::from_secs_f64(at));
        }
    }

    pub async fn pause(&self) {
        let mut s = self.state.lock().await;
        s.intent = false;
        s.playing = false;
        s.buffering = false;
        drop(s);
        if let Some((_, p)) = self.player.lock().await.as_ref() {
            p.pause();
        }
    }

    pub async fn execute(self: &Arc<Self>, request: &Value) -> Result<Value> {
        match request["action"].as_str().unwrap_or_default() {
            "snapshot" => {
                let sleep = self.state.lock().await.sleep_at;
                if sleep.is_some_and(|time| now_ms() >= time) {
                    self.pause().await;
                    self.state.lock().await.sleep_at = None;
                }
                return Ok(self.snapshot().await);
            }
            "load" => {
                let queue: Vec<Track> = serde_json::from_value(request["queue"].clone())?;
                anyhow::ensure!(queue.len() <= 20_000, "queue is too large");
                self.state.lock().await.visited.clear();
                self.options(request).await;
                let result = self
                    .load(
                        queue,
                        request["index"].as_u64().unwrap_or(0) as usize,
                        false,
                    )
                    .await;
                if let Err(error) = result {
                    self.failure(&error).await;
                    return Err(error);
                }
            }
            "play" => {
                self.state.lock().await.intent = true;
                let player = self.player.lock().await.as_ref().map(|(_, p)| p.clone());
                if let Some(p) = player {
                    p.play();
                } else if !self.state.lock().await.external {
                    let s = self.state.lock().await.clone();
                    self.load(s.queue, s.queue_index, false).await?;
                }
            }
            "pause" => {
                if request.get("generation").is_none()
                    || request["generation"].as_u64() == Some(self.state.lock().await.generation)
                {
                    self.pause().await;
                }
            }
            "duck" => {
                let gain = self.state.lock().await.volume
                    * request["amount"].as_f64().unwrap_or(1.0).clamp(0.0, 1.0) as f32;
                if let Some((_, p)) = self.player.lock().await.as_ref() {
                    p.set_gain(gain);
                }
            }
            "stop" => {
                self.nonce.fetch_add(1, Ordering::SeqCst);
                self.pause().await;
                self.player.lock().await.take();
                if let Some(task) = self.events.lock().await.take() {
                    task.abort();
                }
                *self.source.lock().await = None;
                let mut s = self.state.lock().await;
                s.current = None;
                s.external = false;
                s.handoff = None;
            }
            "seek" => {
                self.seek(
                    request["position"]
                        .as_f64()
                        .filter(|v| v.is_finite())
                        .unwrap_or(0.0)
                        .max(0.0),
                )
                .await
            }
            "next" => self.advance(false, false).await?,
            "previous" => {
                if self.state.lock().await.position > 3.0 {
                    self.seek(0.0).await;
                } else {
                    self.advance(false, true).await?;
                }
            }
            "options" => self.options(request).await,
            "queue" => {
                let mut s = self.state.lock().await;
                s.queue = serde_json::from_value(request["queue"].clone())?;
                s.queue_index = request["index"].as_u64().unwrap_or(0) as usize;
            }
            "external-status" => {
                let mut s = self.state.lock().await;
                if s.external && request["generation"].as_u64() == Some(s.generation) {
                    s.playing = request["playing"].as_bool().unwrap_or(false);
                    s.buffering = request["buffering"].as_bool().unwrap_or(false);
                    s.position = request["position"].as_f64().unwrap_or(s.position);
                    s.duration = request["duration"]
                        .as_f64()
                        .filter(|v| *v > 0.0)
                        .unwrap_or(s.duration);
                    if request["error"].as_bool() == Some(true) {
                        s.error = Some("protected-playback-error".into());
                        s.buffering = false;
                        s.playing = false;
                        s.intent = false;
                    }
                    if request["ended"].as_bool() == Some(true) {
                        drop(s);
                        self.advance(true, false).await?;
                    }
                }
            }
            "protected-source" => {
                let source = self.source.lock().await;
                if let Some(source) = source.as_ref() {
                    return Ok(
                        json!({"uri":source.uri,"headers":source.headers,"pssh":base64::engine::general_purpose::STANDARD.encode(&source.pssh)}),
                    );
                }
                return Ok(Value::Null);
            }
            "license" => {
                let s = self.state.lock().await.clone();
                let track = s.current.context("no protected track")?;
                anyhow::ensure!(
                    request["generation"].as_u64() == Some(s.generation),
                    "stale license request"
                );
                let source = self.source.lock().await;
                let source = source.as_ref().context("no protected stream")?;
                let challenge = base64::engine::general_purpose::STANDARD
                    .decode(request["challenge"].as_str().context("missing challenge")?)?;
                anyhow::ensure!(challenge.len() < 1024 * 1024, "oversized license challenge");
                let session = self.hub.session(&track.provider).await?;
                let license = music::drm::native_license(
                    session.api.as_ref(),
                    &track.remote_id,
                    &source.license_context,
                    &challenge,
                )
                .await?;
                return Ok(json!(
                    base64::engine::general_purpose::STANDARD.encode(license)
                ));
            }
            _ => bail!("unsupported engine command"),
        }
        Ok(self.snapshot().await)
    }

    async fn options(&self, r: &Value) {
        let mut s = self.state.lock().await;
        if let Some(shuffle) = r["shuffle"].as_bool() {
            if shuffle != s.shuffle {
                s.visited.clear();
                let index = s.queue_index;
                s.visited.insert(index);
            }
            s.shuffle = shuffle;
        }
        if let Some(repeat) = r["repeat"]
            .as_str()
            .filter(|v| matches!(*v, "none" | "one" | "all"))
        {
            s.repeat = repeat.into();
        }
        if let Some(volume) = r["volume"].as_f64() {
            s.volume = volume.clamp(0.0, 1.0) as f32;
        }
        if r.get("sleepAt").is_some() {
            s.sleep_at = r["sleepAt"].as_u64();
        }
        let volume = s.volume;
        drop(s);
        if let Some((_, p)) = self.player.lock().await.as_ref() {
            p.set_gain(volume);
        }
    }

    pub async fn download(&self, request: &Value) -> Result<Value> {
        let id = request["provider"].as_str().context("missing provider")?;
        anyhow::ensure!(
            id != "apple",
            "protected downloads need a fresh license on every play"
        );
        let factory = self
            .hub
            .playback(id, request["discard"].as_bool() == Some(true))
            .await?;
        let (player, _events) = factory.start(self.config(1.0));
        let remote = request["id"].as_str().context("missing track")?;
        if request["discard"].as_bool() == Some(true) {
            player.discard(remote);
            return Ok(Value::Null);
        }
        player.download(remote, music::Fraction::default()).await?;
        Ok(json!({"downloaded":player.downloaded(remote)}))
    }
}

fn native_provider(id: &str) -> bool {
    matches!(id, "spotify" | "deezer" | "tidal" | "apple")
}
fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
