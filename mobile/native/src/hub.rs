//! Account and catalogue bridge over the original provider contracts, without a Web API shim.
use anyhow::{Context as _, Result, bail};
use music::{GenreItem, MusicProvider, ProviderSession, SignIn, SignInPrompt};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::Arc,
    time::Duration,
};
use tokio::sync::{Mutex, mpsc};

pub struct Hub {
    providers: HashMap<String, Arc<dyn MusicProvider>>,
    sessions: Mutex<HashMap<String, Arc<ProviderSession>>>,
    flows: Mutex<HashMap<String, Flow>>,
}

struct Flow {
    provider: String,
    state: Arc<std::sync::Mutex<Value>>,
    input: mpsc::UnboundedSender<String>,
    task: tokio::task::JoinHandle<()>,
}

impl Hub {
    /// All credentials are confined to the Android app's no-backup directory.
    pub fn new(private: &Path) -> Result<Arc<Self>> {
        music::credentials::configure_private_root(private)?;
        let providers: Vec<Arc<dyn MusicProvider>> = vec![
            Arc::new(sonora_spotify::SpotifyProvider::new(
                sonora_spotify::AuthConfig::from_env(),
            )),
            Arc::new(sonora_deezer::DeezerProvider::new()),
            Arc::new(sonora_tidal::TidalProvider::new()),
            Arc::new(sonora_apple::AppleProvider::new()),
        ];
        Ok(Arc::new(Self {
            providers: providers
                .into_iter()
                .map(|p| (p.slug().to_owned(), p))
                .collect(),
            sessions: Mutex::new(HashMap::new()),
            flows: Mutex::new(HashMap::new()),
        }))
    }

    pub async fn session(&self, id: &str) -> Result<Arc<ProviderSession>> {
        let mut sessions = self.sessions.lock().await;
        if let Some(session) = sessions.get(id) {
            return Ok(session.clone());
        }
        let provider = self.providers.get(id).context("unsupported provider")?;
        let session = tokio::time::timeout(Duration::from_secs(45), provider.restore())
            .await??
            .context("login-required")?;
        let session = Arc::new(session);
        sessions.insert(id.to_owned(), session.clone());
        Ok(session)
    }

    /// Uses the provider's offline factory for encrypted downloads when it supports one.
    pub async fn playback(
        &self,
        id: &str,
        offline: bool,
    ) -> Result<Arc<dyn music::PlaybackFactory>> {
        if offline {
            if let Some(factory) = self.providers.get(id).and_then(|p| p.offline_playback()) {
                return Ok(factory);
            }
        }
        Ok(self.session(id).await?.playback.clone())
    }

    pub async fn accounts(&self) -> Value {
        let sessions = self.sessions.lock().await;
        Value::Array(self.providers.iter().map(|(id, provider)| {
            let session = sessions.get(id);
            json!({ "id": id, "stored": provider.stored(), "connected": session.is_some(),
                "name": session.map(|s| s.profile.display_name.clone()), "avatar": session.and_then(|s| s.profile.avatar.clone()) })
        }).collect())
    }

    /// Starts cancellable browser/device/token authentication and returns only a flow handle.
    pub async fn begin(self: &Arc<Self>, id: &str) -> Result<Value> {
        let provider = self
            .providers
            .get(id)
            .context("unsupported provider")?
            .clone();
        let mut flows = self.flows.lock().await;
        let stale: Vec<_> = flows
            .iter()
            .filter(|(_, flow)| flow.provider == id)
            .map(|(key, _)| key.clone())
            .collect();
        for key in stale {
            if let Some(flow) = flows.remove(&key) {
                flow.task.abort();
                provider.abandon();
            }
        }
        let flow_id = uuid::Uuid::new_v4().simple().to_string();
        let state = Arc::new(std::sync::Mutex::new(json!({ "status": "pending" })));
        let prompts = state.clone();
        let prompt = Arc::new(move |message: SignInPrompt| {
            let value = match message {
                SignInPrompt::Url(url) => json!({"type":"url", "url":url}),
                SignInPrompt::Window(url) => json!({"type":"url", "url":url}),
                SignInPrompt::Code { code, url } => json!({"type":"code", "code":code,"url":url}),
                SignInPrompt::Secret => json!({"type":"secret"}),
                SignInPrompt::Accounts(accounts) => {
                    json!({"type":"accounts", "accounts": accounts.accounts.into_iter().map(|a| json!({"id":a.id,"name":a.name,"detail":a.detail})).collect::<Vec<_>>()})
                }
            };
            *prompts.lock().unwrap() = json!({ "status": "pending", "prompt": value });
        });
        let (input, receiver) = mpsc::unbounded_channel();
        let hub = self.clone();
        let completion = state.clone();
        let slug = id.to_owned();
        let task = tokio::spawn(async move {
            let result = tokio::time::timeout(
                Duration::from_secs(600),
                provider.sign_in(SignIn::Default, prompt, receiver),
            )
            .await;
            match result {
                Ok(Ok(session)) => {
                    let name = session.profile.display_name.clone();
                    hub.sessions.lock().await.insert(slug, Arc::new(session));
                    *completion.lock().unwrap() = json!({"status":"connected", "name":name});
                }
                Ok(Err(error)) => {
                    *completion.lock().unwrap() = json!({"status":"error","error":fault(&error)})
                }
                Err(_) => {
                    provider.abandon();
                    *completion.lock().unwrap() =
                        json!({"status":"error","error":"sign-in-timeout"});
                }
            }
        });
        flows.insert(
            flow_id.clone(),
            Flow {
                provider: id.to_owned(),
                state,
                input,
                task,
            },
        );
        Ok(json!({ "flow": flow_id }))
    }

    pub async fn auth(&self, request: &Value) -> Result<Value> {
        let id = request["flow"].as_str().context("missing flow")?;
        let mut flows = self.flows.lock().await;
        if request["action"] == "cancel" {
            if let Some(flow) = flows.remove(id) {
                if let Some(provider) = self.providers.get(&flow.provider) {
                    provider.abandon();
                }
                flow.task.abort();
            }
            return Ok(Value::Null);
        }
        let flow = flows.get(id).context("sign-in-timeout")?;
        if request["action"] == "callback" {
            anyhow::ensure!(flow.provider == "spotify", "unsupported auth callback");
            anyhow::ensure!(
                flow.state.lock().unwrap()["status"] == "pending",
                "sign-in-timeout"
            );
            let uri: axum::http::Uri = request["value"]
                .as_str()
                .context("missing callback")?
                .parse()?;
            // The browser intercepts only the registered callback. The original listener
            // still validates the OAuth state and performs the PKCE exchange itself.
            anyhow::ensure!(
                uri.scheme_str() == Some("http")
                    && uri.host() == Some("127.0.0.1")
                    && uri.port_u16() == Some(8989)
                    && uri.path() == "/login",
                "invalid auth callback"
            );
            let target = uri
                .path_and_query()
                .context("missing callback query")?
                .as_str();
            anyhow::ensure!(target.len() < 8192, "oversized auth callback");
            use tokio::io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _};
            tokio::time::timeout(Duration::from_secs(10), async {
                let mut socket = tokio::net::TcpStream::connect(("127.0.0.1", 8989)).await?;
                socket.write_all(format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1:8989\r\nConnection: close\r\n\r\n").as_bytes()).await?;
                let mut status = String::new();
                tokio::io::BufReader::new(socket.take(1024)).read_line(&mut status).await?;
                anyhow::ensure!(status.starts_with("HTTP/1.1 200 "), "invalid auth callback");
                Ok::<_, anyhow::Error>(())
            }).await.context("sign-in-timeout")??;
        }
        if request["action"] == "input" {
            flow.input
                .send(
                    request["value"]
                        .as_str()
                        .context("missing input")?
                        .to_owned(),
                )
                .context("sign-in-timeout")?;
        }
        Ok(flow.state.lock().unwrap().clone())
    }

    pub async fn sign_out(&self, id: &str) -> Result<()> {
        self.sessions.lock().await.remove(id);
        let provider = self.providers.get(id).context("unsupported provider")?;
        provider.abandon();
        provider.sign_out();
        let mut flows = self.flows.lock().await;
        let ids: Vec<_> = flows
            .iter()
            .filter(|(_, f)| f.provider == id)
            .map(|(k, _)| k.clone())
            .collect();
        for key in ids {
            if let Some(flow) = flows.remove(&key) {
                flow.task.abort();
            }
        }
        Ok(())
    }

    /// Dispatches library operations through MusicApi; Spotify stays on librespot spclient.
    pub async fn catalogue(&self, request: &Value) -> Result<Value> {
        let id = request["provider"].as_str().context("missing provider")?;
        let session = self.session(id).await?;
        let api = &session.api;
        let remote = request["id"].as_str().unwrap_or_default();
        match request["method"].as_str().unwrap_or_default() {
            "home" => {
                let home = api.home().await?;
                let mut tracks = home.quick_picks.unwrap_or_default();
                let mut collections = Vec::new();
                for item in home
                    .listen_again
                    .into_iter()
                    .chain(home.sections.into_iter().flat_map(|s| s.items))
                {
                    match item {
                        GenreItem::Track(track) => tracks.push(track),
                        GenreItem::Album(album) => collections.push(album_json(id, album)),
                        GenreItem::Playlist(playlist) => collections.push(playlist_json(id, playlist)),
                        GenreItem::Artist(artist) => collections.push(json!({"id":format!("{id}:artist:{}",artist.id),"remoteId":artist.id,"provider":id,"kind":"artist","title":artist.name,"cover":artist.cover})),
                        _ => {}
                    }
                }
                Ok(
                    json!({"tracks":tracks.iter().filter_map(|t|track_json(id,t)).collect::<Vec<_>>(),"collections":collections}),
                )
            }
            "search" => {
                let query = request["query"].as_str().unwrap_or_default();
                let (tracks, albums, playlists) = tokio::try_join!(
                    api.search(query),
                    api.search_albums(query),
                    api.search_playlists(query)
                )?;
                let mut seen_artists = HashSet::new();
                let artists = tracks.iter().flat_map(|track| track.artist_refs.iter()).filter_map(|artist| {
                    let remote = artist.id.as_ref()?;
                    seen_artists.insert(remote.clone()).then(|| json!({"id":format!("{id}:artist:{remote}"),"remoteId":remote,"provider":id,"kind":"artist","title":artist.name}))
                });
                let collections: Vec<_> = albums
                    .into_iter()
                    .map(|a| album_json(id, a))
                    .chain(playlists.into_iter().map(|p| playlist_json(id, p)))
                    .chain(artists)
                    .collect();
                Ok(
                    json!({"tracks":tracks.iter().filter_map(|t|track_json(id,t)).collect::<Vec<_>>(),"collections":collections}),
                )
            }
            "library" => {
                let (tracks, albums, playlists) =
                    tokio::try_join!(api.saved_tracks(), api.saved_albums(), api.playlists())?;
                Ok(
                    json!({"tracks":tracks.iter().filter_map(|t|track_json(id,t)).map(|mut t|{t["saved"]=json!(true);t}).collect::<Vec<_>>(),"collections":albums.into_iter().map(|a|album_json(id,a)).chain(playlists.into_iter().map(|p|playlist_json(id,p))).collect::<Vec<_>>()}),
                )
            }
            "collection" => {
                let tracks = match request["kind"].as_str().unwrap_or_default() {
                    "album" => api.album_tracks(remote).await?,
                    "artist" => api.artist(remote).await?.top_tracks,
                    _ => api.playlist_tracks(remote).await?,
                };
                Ok(json!(
                    tracks
                        .iter()
                        .filter_map(|t| track_json(id, t))
                        .collect::<Vec<_>>()
                ))
            }
            "artist" => {
                let music::Artist {
                    name,
                    cover_large,
                    biography,
                    monthly_listeners,
                    top_tracks,
                    albums,
                    ..
                } = api.artist(remote).await?;
                let tracks: Vec<_> = top_tracks
                    .iter()
                    .filter_map(|track| track_json(id, track))
                    .collect();
                let albums: Vec<_> = albums
                    .into_iter()
                    .map(|album| album_json(id, album))
                    .collect();
                Ok(
                    json!({"name":name,"cover":cover_large,"biography":biography,"monthlyListeners":monthly_listeners,"tracks":tracks,"albums":albums}),
                )
            }
            "favorite" => {
                api.set_track_saved(remote, request["saved"].as_bool().unwrap_or(false))
                    .await?;
                Ok(Value::Null)
            }
            "create-playlist" => {
                let name = request["name"].as_str().context("missing playlist name")?;
                let remote = api.create_playlist(name).await?;
                Ok(
                    json!({"id":format!("{id}:playlist:{remote}"),"remoteId":remote,"provider":id,"kind":"playlist","title":name}),
                )
            }
            "add-tracks" => {
                let ids: Vec<_> = request["ids"]
                    .as_array()
                    .context("missing tracks")?
                    .iter()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect();
                api.add_tracks_to_playlist(remote, &ids).await?;
                Ok(Value::Null)
            }
            "rename-playlist" => {
                api.rename_playlist(remote, request["name"].as_str().context("missing name")?)
                    .await?;
                Ok(Value::Null)
            }
            "delete-playlist" => {
                api.delete_playlist(remote).await?;
                Ok(Value::Null)
            }
            "radio" => {
                let radio = session
                    .features
                    .get::<dyn music::features::Radio>()
                    .context("radio is unavailable for this provider")?;
                let (tracks, _) = radio.track_radio(remote, None).await?;
                Ok(json!(
                    tracks
                        .iter()
                        .filter_map(|t| track_json(id, t))
                        .collect::<Vec<_>>()
                ))
            }
            _ => bail!("unsupported catalogue operation"),
        }
    }
}

pub fn fault(error: &anyhow::Error) -> &'static str {
    if let Some(music::SignInFailure(problem)) = error.downcast_ref::<music::SignInFailure>() {
        return match problem {
            music::SignInProblem::Premium => "premium-required",
            music::SignInProblem::Credentials => "session-expired",
            music::SignInProblem::Cancelled => "sign-in-cancelled",
            music::SignInProblem::Region => "region-unavailable",
            _ => "provider-unavailable",
        };
    }
    // Classify locally; never expose provider error chains or signed URLs to JS/logcat.
    let detail = error
        .chain()
        .map(|e| e.to_string().to_lowercase())
        .collect::<Vec<_>>()
        .join(" ");
    if detail.contains("certificate") || detail.contains("tls handshake") {
        return "secure-connection-error";
    }
    if detail.contains("timed out")
        || detail.contains("deadline has elapsed")
        || detail.contains("sign-in-timeout")
    {
        return "service-timeout";
    }
    if detail.contains("429") {
        return "rate-limited";
    }
    if detail.contains("403 forbidden") || detail.contains("401 unauthorized") {
        return "service-access-denied";
    }
    if error.chain().any(|e| e.to_string() == "login-required") {
        "login-required"
    } else {
        "provider-unavailable"
    }
}

fn track_json(id: &str, track: &music::Track) -> Option<Value> {
    let remote = track.id.as_ref()?;
    Some(
        json!({"id":format!("{id}:{remote}"),"remoteId":remote,"provider":id,"title":track.name,"artist":track.artists,"album":track.album,"duration":track.duration.as_secs_f64(),"cover":track.cover,"albumId":track.album_id,"artistId":track.artist_refs.first().and_then(|a|a.id.clone()),"playable":track.playable}),
    )
}
fn album_json(id: &str, album: music::Album) -> Value {
    json!({"id":format!("{id}:album:{}",album.id),"remoteId":album.id,"provider":id,"kind":"album","title":album.name,"subtitle":album.artists,"cover":album.cover,"count":album.track_count})
}
fn playlist_json(id: &str, p: music::Playlist) -> Value {
    json!({"id":format!("{id}:playlist:{}",p.id),"remoteId":p.id,"provider":id,"kind":"playlist","title":p.name,"subtitle":p.owner,"cover":p.cover,"count":p.track_count,"owned":p.owned})
}
