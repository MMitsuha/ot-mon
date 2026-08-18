use crate::api::types::*;
use crate::config::SrunConfig;
use crate::error::{OtMonError, Result};
use reqwest::Client;
use serde::Serialize;
use serde::de::DeserializeOwned;
use std::time::Duration;
use tokio::sync::{Mutex, MutexGuard};

const API_TIMEOUT: Duration = Duration::from_secs(75);
// 上游的随机批量登录是串行网络操作，100 条请求的最坏情况可接近两小时。
const BATCH_API_TIMEOUT: Duration = Duration::from_secs(2 * 60 * 60);
const MAX_RANDOM_LOGIN_BATCH: u32 = 100;
const RETRY_DELAY: Duration = Duration::from_secs(5);

pub struct SrunClient {
    client: Client,
    base_url: String,
    parent_interface: String,
    api_key: Option<String>,
    operation_lock: Mutex<()>,
    relogin_workflow_lock: Mutex<()>,
}

impl SrunClient {
    pub fn new(config: &SrunConfig) -> Self {
        Self {
            client: Client::builder()
                .connect_timeout(Duration::from_secs(10))
                .build()
                .expect("创建 HTTP 客户端失败"),
            base_url: config.url.trim_end_matches('/').to_string(),
            parent_interface: config.parent_interface.clone(),
            api_key: config.api_key.clone(),
            operation_lock: Mutex::new(()),
            relogin_workflow_lock: Mutex::new(()),
        }
    }

    /// Serialize the complete read/login/upload workflow. The upstream lock
    /// alone only protects one HTTP request and cannot prevent a stale device
    /// snapshot from overwriting another relogin's freshly uploaded config.
    pub(crate) async fn lock_relogin_workflow(&self) -> MutexGuard<'_, ()> {
        self.relogin_workflow_lock.lock().await
    }

    async fn post_json<Request, Response>(
        &self,
        path: &str,
        body: &Request,
        timeout: Duration,
    ) -> Result<SrunApiResponse<Response>>
    where
        Request: Serialize + ?Sized,
        Response: DeserializeOwned,
    {
        let url = format!("{}{path}", self.base_url);
        let request = self.client.post(&url).json(body).timeout(timeout);
        let request = match &self.api_key {
            Some(api_key) => request.header("X-API-Key", api_key.as_str()),
            None => request,
        };
        let response = request.send().await?;
        let status = response.status();
        let envelope: SrunApiResponse<Response> = response.json().await?;

        if status.is_success() != envelope.success {
            return Err(OtMonError::SrunProtocol(format!(
                "{path} 的 HTTP 状态 {status} 与 success={} 不一致",
                envelope.success
            )));
        }

        Ok(envelope)
    }

    fn response_data<T>(response: SrunApiResponse<T>, target: &str) -> Result<Option<T>> {
        let SrunApiResponse {
            success,
            data,
            error,
        } = response;

        match (success, data, error) {
            (true, data, None) => Ok(data),
            (true, _, Some(error)) => Err(OtMonError::SrunProtocol(format!(
                "成功响应不应包含 error: {error}"
            ))),
            (false, Some(_), _) => Err(OtMonError::SrunProtocol(
                "失败响应不应包含 data".to_string(),
            )),
            (false, None, error) => Err(OtMonError::SrunOperationFailed {
                operation: target.to_string(),
                message: error
                    .map(|error| error.to_string())
                    .unwrap_or_else(|| "响应失败但未提供错误信息".to_string()),
            }),
        }
    }

    /// 使用随机账号登录 macvlan
    #[allow(dead_code)]
    pub async fn login_macvlan(&self, mac_address: &str) -> Result<SrunLoginData> {
        let _operation_guard = self.operation_lock.lock().await;
        let req = SrunLoginRequest {
            parent_interface: self.parent_interface.clone(),
            mac_address: mac_address.to_string(),
        };
        let resp = self
            .post_json("/api/login/macvlan", &req, API_TIMEOUT)
            .await?;
        Self::response_data(resp, &format!("login/macvlan mac={mac_address}"))?.ok_or_else(|| {
            OtMonError::SrunProtocol(format!(
                "/api/login/macvlan 响应成功但没有登录数据 (mac={mac_address})"
            ))
        })
    }

    /// 批量随机 MAC 登录
    async fn login_random(
        &self,
        count: u32,
        userinfo_path: Option<&str>,
    ) -> Result<SrunRandomLoginBatchResult> {
        // 新版上游在已有 macvlan 操作时立即返回 409；daemon 内的轮询、定时任务和
        // Telegram 命令共享此客户端，因此先在本地排队，避免它们互相抢占。
        let _operation_guard = self.operation_lock.lock().await;
        let req = SrunRandomLoginRequest {
            parent_interface: self.parent_interface.clone(),
            count,
            userinfo_path: userinfo_path.map(|s| s.to_string()),
        };
        let resp = self
            .post_json("/api/login/random", &req, BATCH_API_TIMEOUT)
            .await?;
        Self::response_data(resp, &format!("login/random count={count}"))?.ok_or_else(|| {
            OtMonError::SrunProtocol("/api/login/random 响应成功但没有批次数据".to_string())
        })
    }

    /// 批量登录直到凑够 needed 个成功 MAC（自动重试）
    pub async fn login_random_until_success(
        &self,
        needed: u32,
        max_retries: u32,
        userinfo_path: Option<&str>,
    ) -> Result<Vec<String>> {
        let mut successful_macs: Vec<String> = Vec::new();
        let mut remaining = needed;
        let mut retries_remaining = max_retries;
        let mut batch_count = 0_u32;

        while remaining > 0 {
            let requested = remaining.min(MAX_RANDOM_LOGIN_BATCH);
            let successful_before = successful_macs.len();
            let batch = self.login_random(requested, userinfo_path).await?;
            batch_count = batch_count.saturating_add(1);
            if batch.requested != requested
                || batch.attempted != batch.results.len() as u32
                || batch.succeeded.checked_add(batch.failed) != Some(batch.attempted)
            {
                tracing::warn!(
                    requested = batch.requested,
                    expected_requested = requested,
                    attempted = batch.attempted,
                    results = batch.results.len(),
                    succeeded = batch.succeeded,
                    failed = batch.failed,
                    "srun 批量登录统计字段不一致"
                );
            }
            if let Some(reason) = &batch.stopped_reason {
                tracing::warn!(reason, "srun 提前停止批量登录");
            }

            for result in batch.results {
                let SrunRandomLoginResult {
                    mac,
                    success,
                    data,
                    error,
                } = result;

                if let Some(error) = error {
                    if error.requires_manual_intervention() {
                        return Err(OtMonError::SrunOperationFailed {
                            operation: format!("login/random mac={mac}"),
                            message: format!("{error}; 上游要求检查网络状态后再手动重试"),
                        });
                    }
                    tracing::warn!(%mac, %error, success, "忽略带错误信息的批量登录条目");
                    continue;
                }
                if !success {
                    tracing::warn!(%mac, "批量登录失败但上游未提供错误信息");
                    continue;
                }
                let Some(data) = data else {
                    tracing::warn!(%mac, "忽略缺少 data 的批量登录成功条目");
                    continue;
                };
                if data
                    .mac
                    .as_deref()
                    .is_none_or(|logged_mac| !logged_mac.eq_ignore_ascii_case(&mac))
                {
                    tracing::warn!(%mac, login_mac = ?data.mac, "忽略 MAC 字段不一致的成功条目");
                    continue;
                }
                if mac.is_empty()
                    || successful_macs.len() >= needed as usize
                    || successful_macs.len() - successful_before >= requested as usize
                {
                    tracing::warn!(%mac, needed, "忽略 MAC 为空或超出请求数量的成功条目");
                    continue;
                }
                if successful_macs
                    .iter()
                    .any(|existing| existing.eq_ignore_ascii_case(&mac))
                {
                    tracing::warn!(%mac, "忽略重复的批量登录成功 MAC");
                    continue;
                }
                successful_macs.push(mac);
            }

            remaining = needed.saturating_sub(successful_macs.len() as u32);
            let succeeded = (successful_macs.len() - successful_before) as u32;
            if remaining > 0 && succeeded < requested {
                if retries_remaining == 0 {
                    break;
                }
                let retry = max_retries - retries_remaining + 1;
                retries_remaining -= 1;
                tracing::info!(retry, remaining, "重试批量登录");
                tokio::time::sleep(RETRY_DELAY).await;
            }
        }

        if successful_macs.is_empty() && needed > 0 {
            return Err(OtMonError::SrunOperationFailed {
                operation: format!("login/random count={needed}"),
                message: format!("经过 {batch_count} 个批次仍未获得可用 MAC"),
            });
        }

        if (successful_macs.len() as u32) < needed {
            tracing::error!(
                needed,
                got = successful_macs.len(),
                "批量登录未能凑够所需数量"
            );
        }

        Ok(successful_macs)
    }

    /// 登出 macvlan
    #[allow(dead_code)]
    pub async fn logout_macvlan(&self, mac_address: &str) -> Result<()> {
        let _operation_guard = self.operation_lock.lock().await;
        let req = SrunLogoutRequest {
            parent_interface: self.parent_interface.clone(),
            mac_address: mac_address.to_string(),
        };
        let resp: SrunApiResponse<()> = self
            .post_json("/api/logout/macvlan", &req, API_TIMEOUT)
            .await?;
        Self::response_data(resp, &format!("logout/macvlan mac={mac_address}"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::SrunClient;
    use crate::config::SrunConfig;
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};
    use tokio::sync::oneshot;
    use tokio::time::{Duration, timeout};

    #[tokio::test]
    async fn relogin_workflow_lock_serializes_complete_workflows() {
        let client = Arc::new(SrunClient::new(&SrunConfig {
            url: "http://127.0.0.1:1".to_string(),
            parent_interface: "eth0".to_string(),
            api_key: None,
        }));
        let first_guard = client.lock_relogin_workflow().await;
        let (acquired_tx, mut acquired_rx) = oneshot::channel();
        let waiting_client = client.clone();
        let waiter = tokio::spawn(async move {
            let _second_guard = waiting_client.lock_relogin_workflow().await;
            let _ = acquired_tx.send(());
        });

        tokio::task::yield_now().await;
        assert!(matches!(
            acquired_rx.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        ));

        drop(first_guard);
        timeout(Duration::from_secs(1), acquired_rx)
            .await
            .expect("second workflow should acquire the released lock")
            .expect("waiter should signal lock acquisition");
        waiter.await.unwrap();
    }

    async fn read_request(stream: &mut TcpStream) -> String {
        let mut request = Vec::new();
        let mut header_end = None;
        let mut content_length = 0;

        loop {
            let mut chunk = [0_u8; 4096];
            let read = stream.read(&mut chunk).await.unwrap();
            assert!(read > 0, "client closed before sending a complete request");
            request.extend_from_slice(&chunk[..read]);

            if header_end.is_none()
                && let Some(position) = request.windows(4).position(|part| part == b"\r\n\r\n")
            {
                let end = position + 4;
                let headers = String::from_utf8_lossy(&request[..end]);
                content_length = headers
                    .lines()
                    .find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        name.eq_ignore_ascii_case("content-length")
                            .then(|| value.trim().parse::<usize>().unwrap())
                    })
                    .unwrap_or_default();
                header_end = Some(end);
            }

            if header_end.is_some_and(|end| request.len() >= end + content_length) {
                return String::from_utf8(request).unwrap();
            }
        }
    }

    async fn write_response(stream: &mut TcpStream, status: &str, body: &str) {
        let response = format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        stream.write_all(response.as_bytes()).await.unwrap();
    }

    async fn spawn_one_shot_server(
        response_status: &'static str,
        response_body: &'static str,
    ) -> (
        String,
        oneshot::Receiver<String>,
        tokio::task::JoinHandle<()>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (request_tx, request_rx) = oneshot::channel();

        let handle = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            request_tx.send(read_request(&mut stream).await).unwrap();
            write_response(&mut stream, response_status, response_body).await;
        });

        (format!("http://{address}"), request_rx, handle)
    }

    async fn spawn_test_server(
        responses: Vec<(String, String)>,
    ) -> (
        String,
        oneshot::Receiver<Vec<String>>,
        tokio::task::JoinHandle<()>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (requests_tx, requests_rx) = oneshot::channel();

        let handle = tokio::spawn(async move {
            let mut requests = Vec::with_capacity(responses.len());
            for (status, body) in responses {
                let (mut stream, _) = listener.accept().await.unwrap();
                requests.push(read_request(&mut stream).await);
                write_response(&mut stream, &status, &body).await;
            }
            requests_tx.send(requests).unwrap();
        });

        (format!("http://{address}"), requests_rx, handle)
    }

    fn successful_batch(macs: &[String]) -> String {
        let results: Vec<_> = macs
            .iter()
            .map(|mac| {
                serde_json::json!({
                    "mac": mac,
                    "success": true,
                    "data": {
                        "ip": "10.0.0.8",
                        "username": "campus-user",
                        "mac": mac
                    }
                })
            })
            .collect();
        serde_json::json!({
            "success": true,
            "data": {
                "requested": macs.len(),
                "attempted": macs.len(),
                "succeeded": macs.len(),
                "failed": 0,
                "results": results
            }
        })
        .to_string()
    }

    #[tokio::test]
    async fn sends_api_key_and_accepts_current_random_login_contract() {
        let response = r#"{
            "success": true,
            "data": {
                "requested": 1,
                "attempted": 1,
                "succeeded": 1,
                "failed": 0,
                "results": [{
                    "mac": "02:11:22:33:44:55",
                    "success": true,
                    "data": {
                        "ip": "10.0.0.8",
                        "username": "campus-user",
                        "mac": "02:11:22:33:44:55"
                    }
                }]
            }
        }"#;
        let (url, request_rx, server) = spawn_one_shot_server("200 OK", response).await;
        let client = SrunClient::new(&SrunConfig {
            url,
            parent_interface: "eth0".to_string(),
            api_key: Some("test-secret".to_string()),
        });

        let macs = client
            .login_random_until_success(1, 0, Some("/etc/srun/line-a.json"))
            .await
            .unwrap();
        assert_eq!(macs, ["02:11:22:33:44:55"]);

        let request = request_rx.await.unwrap();
        let request_lowercase = request.to_ascii_lowercase();
        assert!(request.starts_with("POST /api/login/random HTTP/1.1\r\n"));
        assert!(request_lowercase.contains("\r\nx-api-key: test-secret\r\n"));
        let (_, body) = request.split_once("\r\n\r\n").unwrap();
        let body: serde_json::Value = serde_json::from_str(body).unwrap();
        assert_eq!(body["parent_interface"], "eth0");
        assert_eq!(body["count"], 1);
        assert_eq!(body["userinfo_path"], "/etc/srun/line-a.json");

        server.await.unwrap();
    }

    #[tokio::test]
    async fn does_not_retry_cleanup_failures() {
        let response = r#"{
            "success": true,
            "data": {
                "requested": 1,
                "attempted": 1,
                "succeeded": 0,
                "failed": 1,
                "stopped_reason": "Temporary-interface cleanup failed.",
                "results": [{
                    "mac": "02:11:22:33:44:55",
                    "success": false,
                    "error": {
                        "code": "cleanup_failed_after_success",
                        "message": "Check the server logs and network state."
                    }
                }]
            }
        }"#;
        let (url, request_rx, server) = spawn_one_shot_server("200 OK", response).await;
        let client = SrunClient::new(&SrunConfig {
            url,
            parent_interface: "eth0".to_string(),
            api_key: None,
        });

        let error = timeout(
            Duration::from_secs(2),
            client.login_random_until_success(1, 3, None),
        )
        .await
        .expect("cleanup failure should return before the five-second retry delay")
        .unwrap_err();
        assert!(error.to_string().contains("cleanup_failed_after_success"));
        assert!(error.to_string().contains("手动重试"));

        let request = request_rx.await.unwrap();
        assert!(request.starts_with("POST /api/login/random HTTP/1.1\r\n"));
        server.await.unwrap();
    }

    #[tokio::test]
    async fn returns_error_when_no_login_succeeds() {
        let response = r#"{
            "success": true,
            "data": {
                "requested": 2,
                "attempted": 2,
                "succeeded": 1,
                "failed": 1,
                "results": [
                    {
                        "mac": "02:11:22:33:44:55",
                        "success": false,
                        "error": {
                            "code": "authentication_failed",
                            "message": "The portal rejected the login request."
                        }
                    },
                    {
                        "mac": "02:66:77:88:99:aa",
                        "success": true,
                        "data": {
                            "ip": "10.0.0.9",
                            "username": "campus-user",
                            "mac": "02:00:00:00:00:01"
                        }
                    }
                ]
            }
        }"#;
        let (url, request_rx, server) = spawn_one_shot_server("200 OK", response).await;
        let client = SrunClient::new(&SrunConfig {
            url,
            parent_interface: "eth0".to_string(),
            api_key: None,
        });

        let error = client
            .login_random_until_success(2, 0, None)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("仍未获得可用 MAC"));

        request_rx.await.unwrap();
        server.await.unwrap();
    }

    #[tokio::test]
    async fn propagates_structured_logout_errors() {
        let response = r#"{
            "success": false,
            "error": {
                "code": "operation_in_progress",
                "message": "Another network operation is already in progress."
            }
        }"#;
        let (url, request_rx, server) = spawn_one_shot_server("409 Conflict", response).await;
        let client = SrunClient::new(&SrunConfig {
            url,
            parent_interface: "eth0".to_string(),
            api_key: None,
        });

        let error = client
            .logout_macvlan("02:11:22:33:44:55")
            .await
            .unwrap_err();
        assert!(error.to_string().contains("operation_in_progress"));

        let request = request_rx.await.unwrap();
        let (_, body) = request.split_once("\r\n\r\n").unwrap();
        let body: serde_json::Value = serde_json::from_str(body).unwrap();
        assert_eq!(body["mac_address"], "02:11:22:33:44:55");
        server.await.unwrap();
    }

    #[tokio::test]
    async fn rejects_http_and_envelope_status_mismatch() {
        let response = r#"{
            "success": true,
            "data": {
                "requested": 1,
                "attempted": 0,
                "succeeded": 0,
                "failed": 0,
                "results": []
            }
        }"#;
        let (url, request_rx, server) =
            spawn_one_shot_server("500 Internal Server Error", response).await;
        let client = SrunClient::new(&SrunConfig {
            url,
            parent_interface: "eth0".to_string(),
            api_key: None,
        });

        let error = client
            .login_random_until_success(1, 0, None)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("HTTP 状态"));
        assert!(error.to_string().contains("500 Internal Server Error"));

        request_rx.await.unwrap();
        server.await.unwrap();
    }

    #[tokio::test]
    async fn splits_requests_at_the_upstream_batch_limit() {
        let first_batch: Vec<_> = (0..100)
            .map(|index| format!("02:00:00:00:00:{index:02x}"))
            .collect();
        let second_batch = vec!["02:00:00:00:00:fe".to_string()];
        let responses = vec![
            ("200 OK".to_string(), successful_batch(&first_batch)),
            ("200 OK".to_string(), successful_batch(&second_batch)),
        ];
        let (url, requests_rx, server) = spawn_test_server(responses).await;
        let client = SrunClient::new(&SrunConfig {
            url,
            parent_interface: "eth0".to_string(),
            api_key: None,
        });

        let macs = client
            .login_random_until_success(101, 0, None)
            .await
            .unwrap();
        assert_eq!(macs.len(), 101);

        let requests = requests_rx.await.unwrap();
        let counts: Vec<_> = requests
            .iter()
            .map(|request| {
                let (_, body) = request.split_once("\r\n\r\n").unwrap();
                serde_json::from_str::<serde_json::Value>(body).unwrap()["count"]
                    .as_u64()
                    .unwrap()
            })
            .collect();
        assert_eq!(counts, [100, 1]);
        server.await.unwrap();
    }
}
