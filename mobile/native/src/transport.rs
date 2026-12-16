//! App-private progressive spool. The OS player reads ranges while upstream Rust renews URLs.
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{Context as _, Result, bail};
use axum::{
    Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use serde_json::{Value, json};
use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
    sync::{Mutex, watch},
    task::JoinHandle,
};
use ytmusic::{AudioFormat, AudioStream, YtMusic};

const MAX_BYTES: u64 = 64 * 1024 * 1024;
const MAX_STREAMS: usize = 3;

#[derive(Clone, Default)]
struct Progress {
    available: u64,
    complete: bool,
    failed: bool,
}

struct Asset {
    path: PathBuf,
    total: u64,
    mime: String,
    progress: watch::Sender<Progress>,
    download: std::sync::Mutex<Option<JoinHandle<()>>>,
}

impl Drop for Asset {
    fn drop(&mut self) {
        if let Some(task) = self.download.lock().unwrap().take() {
            task.abort();
        }
        let _ = std::fs::remove_file(&self.path);
    }
}

pub struct Transport {
    folder: PathBuf,
    port: u16,
    assets: Mutex<HashMap<String, Arc<Asset>>>,
}

impl Transport {
    /// Binds only to loopback; a random 128-bit path protects every media resource.
    pub async fn start(folder: PathBuf) -> Result<Arc<Self>> {
        tokio::fs::create_dir_all(&folder).await?;
        // An OS process death may leave spools behind. They contain no persistent downloads.
        let mut files = tokio::fs::read_dir(&folder).await?;
        while let Some(file) = files.next_entry().await? {
            if file.path().extension().is_some_and(|ext| ext == "spool") {
                let _ = tokio::fs::remove_file(file.path()).await;
            }
        }
        let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await?;
        let core = Arc::new(Self {
            folder,
            port: listener.local_addr()?.port(),
            assets: Mutex::new(HashMap::new()),
        });
        let router = Router::new()
            .route("/{token}", get(serve))
            .with_state(core.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        Ok(core)
    }

    /// Opens a verified upstream body before returning a playable local URL.
    pub async fn open(
        &self,
        format: AudioFormat,
        mut stream: AudioStream,
        api: Arc<YtMusic>,
    ) -> Result<Value> {
        let total = stream
            .total()
            .or(format.content_length)
            .context("stream has no length")?;
        if total == 0 || total > MAX_BYTES {
            bail!("stream exceeds mobile spool limit");
        }
        let token = uuid::Uuid::new_v4().simple().to_string();
        let path = self.folder.join(format!("{token}.spool"));
        let mut file = File::create(&path).await?;
        let (progress, _) = watch::channel(Progress::default());
        let asset = Arc::new(Asset {
            path,
            total,
            mime: format
                .mime
                .split(';')
                .next()
                .unwrap_or("audio/mp4")
                .to_owned(),
            progress: progress.clone(),
            download: std::sync::Mutex::new(None),
        });
        let task = tokio::spawn(async move {
            // AudioStream's renewal keeps a weak client; retain its authenticated owner.
            let _api = api;
            let mut available = 0;
            let result: Result<()> = async {
                while let Some(bytes) = stream.chunk().await? {
                    if available + bytes.len() as u64 > total {
                        bail!("invalid stream size");
                    }
                    file.write_all(&bytes).await?;
                    file.flush().await?;
                    available += bytes.len() as u64;
                    progress.send_replace(Progress {
                        available,
                        complete: available == total,
                        failed: false,
                    });
                }
                if available != total {
                    bail!("truncated audio stream");
                }
                Ok(())
            }
            .await;
            progress.send_replace(Progress {
                available,
                complete: true,
                failed: result.is_err(),
            });
        });
        *asset.download.lock().unwrap() = Some(task);
        let mut assets = self.assets.lock().await;
        if assets.len() >= MAX_STREAMS {
            bail!("release previous mobile streams before opening another");
        }
        assets.insert(token.clone(), asset);
        Ok(
            json!({ "uri": format!("http://127.0.0.1:{}/{token}", self.port), "token": token, "mime": format.mime, "duration": format.duration.map(|d| d.as_secs_f64()), "bitrate": format.bitrate }),
        )
    }

    pub async fn release(&self, token: &str) {
        self.assets.lock().await.remove(token);
    }
    pub async fn clear(&self) {
        self.assets.lock().await.clear();
    }
}

/// Implements single byte ranges, including suffix probes made by AVPlayer and ExoPlayer.
fn range(value: Option<&str>, total: u64) -> Option<(u64, u64, bool)> {
    let Some(value) = value else {
        return Some((0, total - 1, false));
    };
    let (start, end) = value.strip_prefix("bytes=")?.split_once('-')?;
    if end.contains(',') {
        return None;
    }
    if start.is_empty() {
        let suffix: u64 = end.parse().ok()?;
        return (suffix > 0).then_some((total.saturating_sub(suffix), total - 1, true));
    }
    let start: u64 = start.parse().ok()?;
    let end = if end.is_empty() {
        total - 1
    } else {
        end.parse::<u64>().ok()?.min(total - 1)
    };
    (start < total && start <= end).then_some((start, end, true))
}

async fn serve(
    State(core): State<Arc<Transport>>,
    Path(token): Path<String>,
    method: Method,
    headers: HeaderMap,
) -> Response {
    let Some(asset) = core.assets.lock().await.get(&token).cloned() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Some((start, end, partial)) = range(
        headers.get(header::RANGE).and_then(|v| v.to_str().ok()),
        asset.total,
    ) else {
        return (
            StatusCode::RANGE_NOT_SATISFIABLE,
            [(header::CONTENT_RANGE, format!("bytes */{}", asset.total))],
        )
            .into_response();
    };
    let mut builder = Response::builder()
        .status(if partial {
            StatusCode::PARTIAL_CONTENT
        } else {
            StatusCode::OK
        })
        .header(header::CONTENT_TYPE, &asset.mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, end - start + 1)
        .header(header::CACHE_CONTROL, "no-store");
    if partial {
        builder = builder.header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{end}/{}", asset.total),
        );
    }
    if method == Method::HEAD {
        return builder.body(Body::empty()).unwrap();
    }
    let body: std::pin::Pin<
        Box<dyn futures_core::Stream<Item = std::io::Result<bytes::Bytes>> + Send>,
    > = Box::pin(async_stream::try_stream! {
        let mut file = File::open(&asset.path).await?;
        file.seek(std::io::SeekFrom::Start(start)).await?;
        let mut progress = asset.progress.subscribe();
        let mut position = start;
        while position <= end {
            let status = progress.borrow_and_update().clone();
            if position < status.available {
                let size = (status.available - position).min(end - position + 1).min(64 * 1024) as usize;
                let mut buffer = vec![0; size];
                file.read_exact(&mut buffer).await?;
                position += size as u64;
                yield bytes::Bytes::from(buffer);
            } else if status.complete || status.failed {
                Err(std::io::Error::other("upstream audio ended early"))?;
            } else {
                tokio::time::timeout(std::time::Duration::from_secs(45), progress.changed()).await
                    .map_err(|_| std::io::Error::other("audio stalled"))?
                    .map_err(|_| std::io::Error::other("audio closed"))?;
            }
        }
    });
    builder.body(Body::from_stream(body)).unwrap()
}
