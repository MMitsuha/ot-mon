//! Minimal HTTP/1.1 fixture server plus fake device and srun-auto-dial APIs
//! for exercising the daemon workflows in tests.

use crate::api::device::DeviceClient;
use crate::api::probe::{ProbeClient, ProbeError, ProbeFuture, ProbeOutcome, ProbeTarget};
use crate::api::srun::SrunClient;
use crate::config::{Config, DeviceConfig, MongoConfig, MonitorConfig, SrunConfig, TelegramConfig};
use crate::context::AppContext;
use crate::db::mongo::MongoStore;
use crate::monitor::cooldown::{CooldownPolicy, ReloginCooldown};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

#[derive(Debug, Clone)]
pub struct Request {
    pub method: String,
    pub path: String,
    headers: Vec<(String, String)>,
    pub body: String,
}

impl Request {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }

    pub fn json(&self) -> serde_json::Value {
        serde_json::from_str(&self.body).unwrap()
    }
}

/// Status line text (for example `"200 OK"`) and JSON body.
pub type Response = (&'static str, String);

/// Answers every request through a responder and records what it received.
/// Each connection carries exactly one exchange and is then closed.
pub struct TestServer {
    pub url: String,
    pub port: u16,
    requests: Arc<Mutex<Vec<Request>>>,
    task: JoinHandle<()>,
}

impl TestServer {
    pub async fn start(respond: impl Fn(&Request) -> Response + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let recorded = requests.clone();

        let task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let Some(request) = read_request(&mut stream).await else {
                    continue;
                };
                let (status, body) = respond(&request);
                recorded.lock().unwrap().push(request);
                write_response(&mut stream, status, &body).await;
            }
        });

        Self {
            url: format!("http://127.0.0.1:{port}"),
            port,
            requests,
            task,
        }
    }

    /// Replies with `responses` in order; an unexpected extra request gets a 500.
    pub async fn sequence(responses: Vec<Response>) -> Self {
        let responses = Mutex::new(VecDeque::from(responses));
        Self::start(move |_| {
            responses
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or(("500 Internal Server Error", "{}".to_string()))
        })
        .await
    }

    pub fn requests(&self) -> Vec<Request> {
        self.requests.lock().unwrap().clone()
    }

    pub fn requests_to(&self, path: &str) -> Vec<Request> {
        self.requests()
            .into_iter()
            .filter(|request| request.path == path)
            .collect()
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn read_request(stream: &mut TcpStream) -> Option<Request> {
    let mut raw = Vec::new();
    let mut header_end = None;
    let mut content_length = 0;

    loop {
        let mut chunk = [0_u8; 4096];
        let read = stream.read(&mut chunk).await.ok()?;
        if read == 0 {
            return None;
        }
        raw.extend_from_slice(&chunk[..read]);

        if header_end.is_none()
            && let Some(position) = raw.windows(4).position(|part| part == b"\r\n\r\n")
        {
            let end = position + 4;
            content_length = String::from_utf8_lossy(&raw[..end])
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    name.eq_ignore_ascii_case("content-length")
                        .then(|| value.trim().parse::<usize>().ok())?
                })
                .unwrap_or_default();
            header_end = Some(end);
        }

        if let Some(end) = header_end
            && raw.len() >= end + content_length
        {
            let head = String::from_utf8_lossy(&raw[..end]).into_owned();
            let body = String::from_utf8_lossy(&raw[end..]).into_owned();
            let mut lines = head.lines();
            let mut request_line = lines.next()?.split_whitespace();
            let method = request_line.next()?.to_string();
            let path = request_line.next()?.to_string();
            let headers = lines
                .filter_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    Some((name.trim().to_string(), value.trim().to_string()))
                })
                .collect();
            return Some(Request {
                method,
                path,
                headers,
                body,
            });
        }
    }
}

async fn write_response(stream: &mut TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    // The client may already have given up on this exchange.
    let _ = stream.write_all(response.as_bytes()).await;
}

pub const LOGIN_INFO_PATH: &str = "/v1.0/login_info";
pub const PPPOE_STATUS_PATH: &str = "/v1.0/devices/multpppoe/status";
pub const SET_CONFIG_PATH: &str = "/v1.0/devices/multpppoe/set_dhcp_conf";
pub const RANDOM_LOGIN_PATH: &str = "/api/login/random";

pub fn ok(body: impl Into<String>) -> Response {
    ("200 OK", body.into())
}

/// A device API reporting `lines` that answers configuration uploads with `upload`.
pub async fn fake_device(lines: serde_json::Value, upload: Response) -> TestServer {
    let total = lines.as_array().map_or(0, Vec::len);
    let status = serde_json::json!({
        "totalline": total,
        "connectedline": 0,
        "multidial": lines,
    })
    .to_string();
    TestServer::start(move |request| match request.path.as_str() {
        LOGIN_INFO_PATH => ok(r#"{"code":0,"result":{"sn":"SN-0001"}}"#),
        PPPOE_STATUS_PATH => ok(status.clone()),
        SET_CONFIG_PATH => upload.clone(),
        _ => ("404 Not Found", "{}".to_string()),
    })
    .await
}

/// The MAC a fake srun-auto-dial hands out for the `index`-th login of a batch.
pub fn fake_mac(index: usize) -> String {
    format!("02:00:00:00:00:{index:02x}")
}

/// An srun-auto-dial API whose random logins always fully succeed.
pub async fn fake_srun() -> TestServer {
    TestServer::start(|request| {
        let count = request.json()["count"].as_u64().unwrap() as usize;
        let results: Vec<_> = (0..count)
            .map(|index| {
                serde_json::json!({
                    "mac": fake_mac(index),
                    "success": true,
                    "data": {"ip": "10.0.0.8", "username": "campus-user", "mac": fake_mac(index)},
                })
            })
            .collect();
        ok(serde_json::json!({
            "success": true,
            "data": {
                "requested": count,
                "attempted": count,
                "succeeded": count,
                "failed": 0,
                "results": results,
            },
        })
        .to_string())
    })
    .await
}

/// An srun-auto-dial API that rejects every operation.
pub async fn failing_srun() -> TestServer {
    TestServer::start(|_| {
        (
            "409 Conflict",
            r#"{"success":false,"error":{"code":"operation_in_progress","message":"busy"}}"#
                .to_string(),
        )
    })
    .await
}

/// A context whose clients talk to the given fakes. Its MongoDB is unreachable
/// and fails fast, like an outage: workflows only log persistence errors, so
/// they must still complete.
pub async fn app_context(
    device_api: &TestServer,
    srun_api: &TestServer,
    devices: Vec<DeviceConfig>,
) -> AppContext {
    let config = Config {
        monitor: MonitorConfig::default(),
        srun: SrunConfig {
            url: srun_api.url.clone(),
            parent_interface: "eth0".to_string(),
            api_key: None,
        },
        mongodb: MongoConfig {
            uri: "mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=50".to_string(),
            database: "ot_mon_test".to_string(),
        },
        telegram: TelegramConfig {
            bot_token: "test-token".to_string(),
            chat_id: "1".to_string(),
        },
        devices,
    };
    AppContext {
        device_client: DeviceClient::with_port(device_api.port),
        srun: SrunClient::new(&config.srun),
        mongo: MongoStore::connect(&config.mongodb).await.unwrap(),
        relogin_cooldown: ReloginCooldown::new(None),
        outbound_probe: Arc::new(crate::api::probe::OutboundProbe::new(
            config.monitor.probe.clone(),
        )),
        config,
    }
}

/// A cooldown that pauses a device's automatic relogins for an hour once
/// `limit` of them ran within an hour.
pub fn hourly_cooldown(limit: u32) -> ReloginCooldown {
    ReloginCooldown::new(Some(CooldownPolicy {
        limit,
        window: Duration::from_secs(3600),
        cooldown: Duration::from_secs(3600),
    }))
}

/// An outbound probe that returns scripted responses in order and counts how
/// often it was called. `None` slots in a response mean "line not reported".
pub struct FakeProbe {
    responses: Mutex<VecDeque<Result<Vec<Option<ProbeOutcome>>, ProbeError>>>,
    calls: AtomicUsize,
}

impl FakeProbe {
    pub fn new(responses: Vec<Result<Vec<Option<ProbeOutcome>>, ProbeError>>) -> Self {
        Self {
            responses: Mutex::new(VecDeque::from(responses)),
            calls: AtomicUsize::new(0),
        }
    }

    pub fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }
}

impl ProbeClient for FakeProbe {
    fn enabled(&self) -> bool {
        true
    }

    fn probe<'a>(&'a self, _device_ip: &'a str, targets: &'a [ProbeTarget]) -> ProbeFuture<'a> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let response = self.responses.lock().unwrap().pop_front();
        Box::pin(async move { response.unwrap_or_else(|| Ok(vec![None; targets.len()])) })
    }
}
