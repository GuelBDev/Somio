//! Mobile transport for Sonora's pinned Rust YouTube client. No browser plays media.
#[cfg(feature = "engine")]
mod engine;
#[cfg(feature = "engine")]
mod hub;
mod transport;

use std::ffi::{CStr, CString, c_char};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use anyhow::{Context as _, Result, bail};
use serde_json::{Value, json};
use tokio::runtime::Runtime;
use tokio::sync::Mutex;
use ytmusic::YtMusic;

static RUNTIME: OnceLock<Runtime> = OnceLock::new();
static CORE: tokio::sync::OnceCell<Core> = tokio::sync::OnceCell::const_new();

struct Core {
    cache: PathBuf,
    client: Mutex<Option<(String, Arc<YtMusic>)>>,
    transport: Arc<transport::Transport>,
    #[cfg(feature = "engine")]
    hub: Arc<hub::Hub>,
    #[cfg(feature = "engine")]
    engine: Arc<engine::Engine>,
}

impl Core {
    async fn client(&self, cookies: &str) -> Arc<YtMusic> {
        let mut current = self.client.lock().await;
        if let Some((saved, api)) = current.as_ref() {
            if saved == cookies {
                return api.clone();
            }
        }
        let api = if cookies.is_empty() {
            YtMusic::anonymous()
        } else {
            YtMusic::with_cookies(cookies)
        };
        let api = Arc::new(api.cache_player(self.cache.join("player")));
        *current = Some((cookies.to_owned(), api.clone()));
        api
    }

    async fn execute(&self, request: Value) -> Result<Value> {
        let operation = request["op"].as_str().context("missing operation")?;
        #[cfg(feature = "engine")]
        match operation {
            "configure" => {
                self.engine
                    .unlock(request["vaultKey"].as_str().context("missing vault key")?)?;
                return Ok(Value::Null);
            }
            "accounts" => return Ok(self.hub.accounts().await),
            "sign-in" => {
                return self
                    .hub
                    .begin(request["provider"].as_str().context("missing provider")?)
                    .await;
            }
            "auth" => return self.hub.auth(&request).await,
            "sign-out" => {
                let id = request["provider"].as_str().context("missing provider")?;
                self.hub.sign_out(id).await?;
                return Ok(Value::Null);
            }
            "provider" => {
                return tokio::time::timeout(
                    std::time::Duration::from_secs(90),
                    self.hub.catalogue(&request),
                )
                .await?;
            }
            "engine" => return self.engine.execute(&request).await,
            "download" => return self.engine.download(&request).await,
            _ => {}
        }
        if operation == "release" {
            self.transport
                .release(request["token"].as_str().unwrap_or_default())
                .await;
            return Ok(Value::Null);
        }
        if operation == "clear" {
            *self.client.lock().await = None;
            self.transport.clear().await;
            return Ok(Value::Null);
        }
        let api = self
            .client(request["cookies"].as_str().unwrap_or_default())
            .await;
        match operation {
            "resolve" => {
                let id = request["videoId"].as_str().context("missing video id")?;
                if id.len() != 11
                    || !id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                {
                    bail!("invalid video id");
                }
                // 256 kbps AAC when available. This avoids Opus containers unsupported by
                // AVPlayer and follows desktop Sonora's highest AAC quality setting.
                let (format, stream) = tokio::time::timeout(
                    std::time::Duration::from_secs(75),
                    api.open_audio_within(id, None),
                )
                .await
                .context("stream resolution timed out")??;
                self.transport.open(format, stream, api).await
            }
            // Catalogue requests also run through the upstream Rust client, including its
            // authentication, visitor context, and cookie rotation handling.
            "call" => {
                let endpoint = request["endpoint"].as_str().context("missing endpoint")?;
                if !matches!(
                    endpoint,
                    "browse"
                        | "search"
                        | "like/like"
                        | "like/removelike"
                        | "playlist/create"
                        | "browse/edit_playlist"
                ) {
                    bail!("unsupported endpoint");
                }
                Ok(tokio::time::timeout(
                    std::time::Duration::from_secs(30),
                    api.execute(endpoint, ytmusic::Client::Music, request["body"].clone()),
                )
                .await
                .context("catalogue request timed out")??)
            }
            _ => bail!("unsupported operation"),
        }
    }
}

/// Runs on a native worker queue. Account secrets never appear in error responses.
pub fn request(input: &str, cache_dir: &str) -> String {
    let result = std::panic::catch_unwind(|| -> Result<Value> {
        let runtime = RUNTIME.get_or_init(|| {
            // Match desktop startup: the combined providers enable both TLS backends.
            // rustls cannot choose between them when a client relies on its process default.
            rustls::crypto::ring::default_provider()
                .install_default()
                .ok();
            tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .expect("cannot start mobile runtime")
        });
        let request: Value = serde_json::from_str(input)?;
        runtime.block_on(async {
            let core = CORE
                .get_or_try_init(|| async {
                    let cache = PathBuf::from(cache_dir).join("sonora-rust");
                    tokio::fs::create_dir_all(&cache).await?;
                    let transport = transport::Transport::start(cache.join("streams")).await?;
                    #[cfg(feature = "engine")]
                    let private =
                        PathBuf::from(request["privateDir"].as_str().unwrap_or(cache_dir))
                            .join("sonora-accounts");
                    #[cfg(feature = "engine")]
                    let hub = hub::Hub::new(&private)?;
                    #[cfg(feature = "engine")]
                    let engine = engine::Engine::new(hub.clone(), &private);
                    Ok::<_, anyhow::Error>(Core {
                        cache,
                        client: Mutex::new(None),
                        transport,
                        #[cfg(feature = "engine")]
                        hub,
                        #[cfg(feature = "engine")]
                        engine,
                    })
                })
                .await?;
            core.execute(request).await
        })
    });
    match result {
        Ok(Ok(value)) => json!({ "ok": true, "value": value }).to_string(),
        // Do not send network error chains (which can contain signed URLs) across the bridge.
        Ok(Err(error)) => {
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            if std::env::var_os("SONORA_CORE_DIAGNOSTICS").is_some() {
                eprintln!("core: {error:#}");
            }
            let _ = error;
            #[cfg(feature = "engine")]
            let code = hub::fault(&error);
            #[cfg(not(feature = "engine"))]
            let code = "native-audio-unavailable";
            json!({ "ok": false, "error": code }).to_string()
        }
        Err(_) => json!({ "ok": false, "error": "native-audio-unavailable" }).to_string(),
    }
}

/// C ABI used by the Apple wrapper. Both inputs must be valid, NUL-terminated UTF-8 strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sonora_request(input: *const c_char, cache: *const c_char) -> *mut c_char {
    let value = if input.is_null() || cache.is_null() {
        json!({ "ok": false, "error": "invalid-request" }).to_string()
    } else {
        request(
            unsafe { CStr::from_ptr(input) }
                .to_str()
                .unwrap_or_default(),
            unsafe { CStr::from_ptr(cache) }
                .to_str()
                .unwrap_or_default(),
        )
    };
    CString::new(value)
        .expect("JSON contains no NUL")
        .into_raw()
}

/// Frees exactly one string returned by `sonora_request`; null is accepted.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sonora_free(value: *mut c_char) {
    if !value.is_null() {
        drop(unsafe { CString::from_raw(value) });
    }
}

#[cfg(target_os = "android")]
mod android {
    use jni::{
        JNIEnv,
        objects::{JClass, JString},
        sys::jstring,
    };
    static APPLICATION: std::sync::OnceLock<jni::objects::GlobalRef> = std::sync::OnceLock::new();

    /// Retains the application context for CPAL's Android device discovery.
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_org_sonora_session_RustCore_initializeAudio(
        env: JNIEnv,
        _class: JClass,
        context: jni::objects::JObject,
    ) {
        if APPLICATION.get().is_some() {
            return;
        }
        let Ok(context) = env.new_global_ref(context) else {
            return;
        };
        let Ok(vm) = env.get_java_vm() else {
            return;
        };
        let pointer = context.as_obj().as_raw();
        if APPLICATION.set(context).is_ok() {
            unsafe {
                ndk_context::initialize_android_context(
                    vm.get_java_vm_pointer().cast(),
                    pointer.cast(),
                );
            }
        }
    }

    /// Initializes certificate verification with Android's real trust store and class loader.
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_org_sonora_session_RustCore_initializeTls(
        mut env: jni_next::EnvUnowned,
        _class: jni_next::objects::JClass,
        context: jni_next::objects::JObject,
    ) {
        env.with_env(|env| rustls_platform_verifier::android::init_with_env(env, context))
            .resolve::<jni_next::errors::ThrowRuntimeExAndDefault>();
    }

    /// JNI entry point called from Expo's asynchronous native function.
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_org_sonora_session_RustCore_requestNative(
        mut env: JNIEnv,
        _class: JClass,
        input: JString,
        cache: JString,
    ) -> jstring {
        let input: String = match env.get_string(&input) {
            Ok(value) => value.into(),
            Err(_) => return std::ptr::null_mut(),
        };
        let cache: String = match env.get_string(&cache) {
            Ok(value) => value.into(),
            Err(_) => return std::ptr::null_mut(),
        };
        env.new_string(super::request(&input, &cache))
            .map(|value| value.into_raw())
            .unwrap_or(std::ptr::null_mut())
    }
}
