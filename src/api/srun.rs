use crate::api::types::{
    SrunApiResponse, SrunRandomLoginBatchResult, SrunRandomLoginRequest, SrunRandomLoginResult,
};
use crate::config::SrunConfig;
use crate::error::{OtMonError, Result};
use anyhow::{Context, ensure};
use reqwest::{Certificate, Client, redirect};
use std::time::Duration;
use tokio::sync::{Mutex, MutexGuard};

const RANDOM_LOGIN_PATH: &str = "/api/login/random";
// 上游的随机批量登录是串行网络操作，100 条请求的最坏情况可接近两小时。
const BATCH_API_TIMEOUT: Duration = Duration::from_secs(2 * 60 * 60);
const MAX_RANDOM_LOGIN_BATCH: u32 = 100;
const RETRY_DELAY: Duration = Duration::from_secs(5);

pub struct SrunClient {
    client: Client,
    login_url: String,
    parent_interface: String,
    api_key: Option<String>,
    operation_lock: Mutex<()>,
    relogin_workflow_lock: Mutex<()>,
}

impl SrunClient {
    pub fn new(config: &SrunConfig) -> anyhow::Result<Self> {
        // Never forward the API key or replay a login at a redirect target.
        let mut builder = Client::builder()
            .redirect(redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10));
        if let Some(pem) = &config.ca_pem {
            ensure!(
                !pem.contains("PRIVATE KEY-----"),
                "srun.ca_pem 只能包含公开证书"
            );
            let certs =
                Certificate::from_pem_bundle(pem.as_bytes()).context("srun.ca_pem 证书格式无效")?;
            ensure!(!certs.is_empty(), "srun.ca_pem 未包含 PEM 证书");
            for cert in certs {
                builder = builder.add_root_certificate(cert);
            }
        }
        Ok(Self {
            client: builder
                .build()
                .context("创建 srun-auto-dial 客户端失败，请检查 srun.ca_pem")?,
            login_url: format!("{}{RANDOM_LOGIN_PATH}", config.url.trim_end_matches('/')),
            parent_interface: config.parent_interface.clone(),
            api_key: config.api_key.clone(),
            operation_lock: Mutex::new(()),
            relogin_workflow_lock: Mutex::new(()),
        })
    }

    /// Serialize the complete read/login/upload workflow. The upstream lock
    /// alone only protects one HTTP request and cannot prevent a stale device
    /// snapshot from overwriting another relogin's freshly uploaded config.
    pub(crate) async fn lock_relogin_workflow(&self) -> MutexGuard<'_, ()> {
        self.relogin_workflow_lock.lock().await
    }

    /// 批量登录直到凑够 needed 个成功 MAC（自动重试）
    pub async fn login_random_until_success(
        &self,
        needed: u32,
        max_retries: u32,
        userinfo_path: Option<&str>,
    ) -> Result<Vec<String>> {
        let mut macs = Vec::new();
        let mut retries = 0_u32;
        let mut batch_count = 0_u32;

        while (macs.len() as u32) < needed {
            let requested = (needed - macs.len() as u32).min(MAX_RANDOM_LOGIN_BATCH);
            let batch = self.login_random(requested, userinfo_path).await?;
            batch_count = batch_count.saturating_add(1);
            warn_on_inconsistent_batch(&batch, requested);

            let accepted = accept_batch(batch.results, requested as usize, &mut macs)?;
            if accepted < requested as usize {
                if retries >= max_retries {
                    break;
                }
                retries += 1;
                tracing::info!(
                    retry = retries,
                    remaining = needed - macs.len() as u32,
                    "🔄 重试批量登录..."
                );
                tokio::time::sleep(RETRY_DELAY).await;
            }
        }

        if macs.is_empty() && needed > 0 {
            return Err(OtMonError::SrunOperationFailed {
                operation: format!("login/random count={needed}"),
                message: format!("经过 {batch_count} 个批次仍未获得可用 MAC"),
            });
        }
        if (macs.len() as u32) < needed {
            tracing::error!(needed, got = macs.len(), "❌ 批量登录未能凑够所需数量");
        }

        Ok(macs)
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
        let body = SrunRandomLoginRequest {
            parent_interface: &self.parent_interface,
            count,
            userinfo_path,
        };
        let mut request = self
            .client
            .post(&self.login_url)
            .json(&body)
            .timeout(BATCH_API_TIMEOUT);
        if let Some(api_key) = &self.api_key {
            request = request.header("X-API-Key", api_key.as_str());
        }
        let response = request.send().await.map_err(OtMonError::SrunRequest)?;
        let status = response.status();
        if status.is_redirection() {
            return Err(OtMonError::SrunProtocol(format!(
                "{RANDOM_LOGIN_PATH} 返回 HTTP {status} 重定向，请将 srun.url 指向后端根地址"
            )));
        }
        let envelope: SrunApiResponse<SrunRandomLoginBatchResult> =
            response.json().await.map_err(|error| {
                if !status.is_success() && error.is_decode() {
                    OtMonError::SrunProtocol(format!(
                        "{RANDOM_LOGIN_PATH} 返回 HTTP {status}，错误响应格式无法解析"
                    ))
                } else {
                    OtMonError::SrunRequest(error)
                }
            })?;

        if status.is_success() != envelope.success {
            return Err(OtMonError::SrunProtocol(format!(
                "{RANDOM_LOGIN_PATH} 的 HTTP 状态 {status} 与 success={} 不一致",
                envelope.success
            )));
        }

        response_data(envelope, count)
    }
}

fn response_data(
    response: SrunApiResponse<SrunRandomLoginBatchResult>,
    count: u32,
) -> Result<SrunRandomLoginBatchResult> {
    let operation = || format!("login/random count={count}");
    match (response.success, response.data, response.error) {
        (true, Some(data), None) => Ok(data),
        (true, None, None) => Err(OtMonError::SrunProtocol(format!(
            "{RANDOM_LOGIN_PATH} 响应成功但没有批次数据"
        ))),
        (true, _, Some(error)) => Err(OtMonError::SrunProtocol(format!(
            "成功响应不应包含 error: {error}"
        ))),
        (false, Some(_), _) => Err(OtMonError::SrunProtocol(
            "失败响应不应包含 data".to_string(),
        )),
        (false, None, Some(error)) => Err(OtMonError::SrunRejected {
            operation: operation(),
            error,
        }),
        (false, None, None) => Err(OtMonError::SrunOperationFailed {
            operation: operation(),
            message: "响应失败但未提供错误信息".to_string(),
        }),
    }
}

fn warn_on_inconsistent_batch(batch: &SrunRandomLoginBatchResult, requested: u32) {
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
            "⚠️ srun 批量登录统计字段不一致"
        );
    }
    if let Some(reason) = &batch.stopped_reason {
        tracing::warn!(%reason, "⚠️ srun 提前停止批量登录");
    }
}

/// Moves the usable MACs of one batch into `macs`, accepting at most `limit`,
/// and returns how many were accepted. Fails without retrying when upstream
/// reports a cleanup problem that needs manual intervention.
fn accept_batch(
    results: Vec<SrunRandomLoginResult>,
    limit: usize,
    macs: &mut Vec<String>,
) -> Result<usize> {
    let mut accepted = 0;

    for SrunRandomLoginResult {
        mac,
        success,
        data,
        error,
    } in results
    {
        if let Some(error) = error {
            if error.requires_manual_intervention() {
                return Err(OtMonError::SrunRejected {
                    operation: format!("login/random mac={mac}"),
                    error,
                });
            }
            tracing::warn!(%mac, %error, success, "⚠️ 忽略带错误信息的批量登录条目");
            continue;
        }
        if !success {
            tracing::warn!(%mac, "⚠️ 批量登录失败但上游未提供错误信息");
            continue;
        }
        let Some(data) = data else {
            tracing::warn!(%mac, "⚠️ 忽略缺少 data 的批量登录成功条目");
            continue;
        };
        if data
            .mac
            .as_deref()
            .is_none_or(|logged_mac| !logged_mac.eq_ignore_ascii_case(&mac))
        {
            tracing::warn!(%mac, login_mac = ?data.mac, "⚠️ 忽略 MAC 字段不一致的成功条目");
            continue;
        }
        if mac.is_empty() || accepted >= limit {
            tracing::warn!(%mac, limit, "⚠️ 忽略 MAC 为空或超出请求数量的成功条目");
            continue;
        }
        if macs
            .iter()
            .any(|existing| existing.eq_ignore_ascii_case(&mac))
        {
            tracing::warn!(%mac, "⚠️ 忽略重复的批量登录成功 MAC");
            continue;
        }
        macs.push(mac);
        accepted += 1;
    }

    Ok(accepted)
}

#[cfg(test)]
mod tests {
    use super::{SrunClient, accept_batch};
    use crate::api::types::{SrunApiError, SrunLoginData, SrunRandomLoginResult};
    use crate::config::SrunConfig;
    use crate::test_support::{TestServer, ok};
    use std::sync::Arc;
    use tokio::sync::oneshot;
    use tokio::time::{Duration, timeout};

    fn client(url: &str, api_key: Option<&str>) -> SrunClient {
        SrunClient::new(&SrunConfig {
            url: url.to_string(),
            parent_interface: "eth0".to_string(),
            api_key: api_key.map(str::to_string),
            ca_pem: None,
        })
        .unwrap()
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

    fn login_result(mac: &str, logged_mac: Option<&str>) -> SrunRandomLoginResult {
        SrunRandomLoginResult {
            mac: mac.to_string(),
            success: true,
            data: Some(SrunLoginData {
                ip: "10.0.0.8".to_string(),
                username: "campus-user".to_string(),
                mac: logged_mac.map(str::to_string),
            }),
            error: None,
        }
    }

    #[tokio::test]
    async fn relogin_workflow_lock_serializes_complete_workflows() {
        let client = Arc::new(client("http://127.0.0.1:1", None));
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

    #[tokio::test]
    async fn sends_api_key_and_accepts_current_random_login_contract() {
        let server = TestServer::sequence(vec![ok(successful_batch(&[
            "02:11:22:33:44:55".to_string()
        ]))])
        .await;
        let client = client(&server.url, Some("test-secret"));

        let macs = client
            .login_random_until_success(1, 0, Some("line-a.json"))
            .await
            .unwrap();
        assert_eq!(macs, ["02:11:22:33:44:55"]);

        let request = server.requests().remove(0);
        assert_eq!(request.method, "POST");
        assert_eq!(request.path, "/api/login/random");
        assert_eq!(request.header("x-api-key"), Some("test-secret"));
        let body = request.json();
        assert_eq!(body["parent_interface"], "eth0");
        assert_eq!(body["count"], 1);
        assert_eq!(body["userinfo_path"], "line-a.json");
    }

    #[tokio::test]
    async fn omits_optional_request_fields() {
        let server = TestServer::sequence(vec![ok(successful_batch(&[
            "02:11:22:33:44:55".to_string()
        ]))])
        .await;

        client(&server.url, None)
            .login_random_until_success(1, 0, None)
            .await
            .unwrap();

        let request = server.requests().remove(0);
        assert_eq!(request.header("x-api-key"), None);
        assert!(request.json().get("userinfo_path").is_none());
    }

    #[tokio::test]
    async fn refuses_to_redirect_authenticated_login() {
        let server = TestServer::sequence(vec![
            ("307 Temporary Redirect\r\nLocation: /other", String::new()),
            ok(successful_batch(&["02:11:22:33:44:55".to_string()])),
        ])
        .await;
        let error = client(&server.url, Some("test-secret"))
            .login_random_until_success(1, 3, None)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("307"));
        assert_eq!(server.requests().len(), 1);
    }

    #[tokio::test]
    async fn preserves_http_status_when_proxy_returns_non_json() {
        let server =
            TestServer::sequence(vec![("502 Bad Gateway", "<html>bad gateway</html>".into())])
                .await;
        let error = client(&server.url, Some("test-secret"))
            .login_random_until_success(1, 3, None)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("502"), "{error}");
        assert_eq!(server.requests().len(), 1);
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
        let server = TestServer::start(move |_| ok(response)).await;
        let client = client(&server.url, None);

        let error = timeout(
            Duration::from_secs(2),
            client.login_random_until_success(1, 3, None),
        )
        .await
        .expect("cleanup failure should return before the five-second retry delay")
        .unwrap_err();
        assert!(error.to_string().contains("cleanup_failed_after_success"));
        assert!(error.to_string().contains("手动重试"));
        assert_eq!(server.requests().len(), 1);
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
        let server = TestServer::sequence(vec![ok(response)]).await;

        let error = client(&server.url, None)
            .login_random_until_success(2, 0, None)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("仍未获得可用 MAC"));
        assert_eq!(server.requests().len(), 1);
    }

    #[tokio::test]
    async fn propagates_structured_operation_errors() {
        let response = r#"{
            "success": false,
            "error": {
                "code": "operation_in_progress",
                "message": "Another network operation is already in progress."
            }
        }"#;
        let server = TestServer::sequence(vec![("409 Conflict", response.to_string())]).await;

        let error = client(&server.url, None)
            .login_random_until_success(1, 0, None)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("operation_in_progress"));
        assert!(error.to_string().contains("login/random count=1"));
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
        let server =
            TestServer::sequence(vec![("500 Internal Server Error", response.to_string())]).await;

        let error = client(&server.url, None)
            .login_random_until_success(1, 0, None)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("HTTP 状态"));
        assert!(error.to_string().contains("500 Internal Server Error"));
    }

    #[tokio::test]
    async fn splits_requests_at_the_upstream_batch_limit() {
        let first_batch: Vec<_> = (0..100)
            .map(|index| format!("02:00:00:00:00:{index:02x}"))
            .collect();
        let second_batch = vec!["02:00:00:00:00:fe".to_string()];
        let server = TestServer::sequence(vec![
            ok(successful_batch(&first_batch)),
            ok(successful_batch(&second_batch)),
        ])
        .await;

        let macs = client(&server.url, None)
            .login_random_until_success(101, 0, None)
            .await
            .unwrap();
        assert_eq!(macs.len(), 101);

        let counts: Vec<_> = server
            .requests()
            .iter()
            .map(|request| request.json()["count"].as_u64().unwrap())
            .collect();
        assert_eq!(counts, [100, 1]);
    }

    #[test]
    fn refuses_invalid_or_empty_trust_material_before_login() {
        for pem in [
            "",
            "not a certificate",
            "-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----",
            "-----BEGIN PRIVATE KEY-----\ninvalid\n-----END PRIVATE KEY-----",
        ] {
            let config = SrunConfig {
                url: "https://example.test:8443".into(),
                parent_interface: "eth0".into(),
                api_key: Some("test-secret".into()),
                ca_pem: Some(pem.into()),
            };
            let Err(error) = SrunClient::new(&config) else {
                panic!("invalid srun.ca_pem was accepted");
            };
            assert!(error.to_string().contains("srun.ca_pem"));
            assert!(!format!("{error:#}").contains("test-secret"));
        }
    }

    #[test]
    fn accepts_only_unique_matching_macs_up_to_the_limit() {
        let mut macs = vec!["02:00:00:00:00:01".to_string()];
        let accepted = accept_batch(
            vec![
                // Already held, compared case-insensitively.
                login_result("02:00:00:00:00:01", Some("02:00:00:00:00:01")),
                // Login data reports a different MAC.
                login_result("02:00:00:00:00:02", Some("02:00:00:00:00:99")),
                login_result("", Some("")),
                login_result("02:00:00:00:00:0A", Some("02:00:00:00:00:0a")),
                // Beyond the requested count.
                login_result("02:00:00:00:00:0b", Some("02:00:00:00:00:0b")),
                SrunRandomLoginResult {
                    error: Some(SrunApiError {
                        code: "authentication_failed".to_string(),
                        message: "rejected".to_string(),
                        field: None,
                    }),
                    ..login_result("02:00:00:00:00:0c", None)
                },
            ],
            1,
            &mut macs,
        )
        .unwrap();

        assert_eq!(accepted, 1);
        assert_eq!(macs, ["02:00:00:00:00:01", "02:00:00:00:00:0A"]);
    }
}
