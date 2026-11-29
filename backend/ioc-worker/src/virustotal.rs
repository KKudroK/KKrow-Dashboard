use anyhow::{Context, Result};
use reqwest::{
    header::{HeaderValue, ACCEPT, RETRY_AFTER},
    redirect::Policy,
    Client,
};
use serde_json::Value;
use std::{collections::BTreeMap, time::Duration};

pub struct VirusTotal {
    client: Client,
    key: HeaderValue,
}

#[derive(Debug, PartialEq)]
pub enum Outcome {
    Found {
        stats: Option<BTreeMap<String, u64>>,
        analyzed_at: Option<i64>,
    },
    NoReport,
    Retry(&'static str),
    RateLimited {
        code: &'static str,
        until: i64,
    },
    ConfigurationError,
    Failed(&'static str),
}

pub struct Reply {
    pub status: Option<u16>,
    pub outcome: Outcome,
}

impl VirusTotal {
    pub fn new(api_key: &str) -> Result<Self> {
        let mut key = HeaderValue::from_str(api_key).context("Invalid API key format")?;
        key.set_sensitive(true);
        let client = Client::builder()
            .https_only(true)
            .redirect(Policy::none())
            .timeout(Duration::from_secs(20))
            .no_proxy()
            .build()
            .context("Could not initialize VirusTotal HTTPS client")?;
        Ok(Self { client, key })
    }

    pub async fn lookup(&self, kind: &str, value: &str) -> Reply {
        let path = match kind {
            "ip" => "ip_addresses",
            "domain" => "domains",
            "sha256" => "files",
            _ => {
                return Reply {
                    status: None,
                    outcome: Outcome::Failed("unsupported_indicator"),
                }
            }
        };
        let response = self
            .client
            .get(format!("https://www.virustotal.com/api/v3/{path}/{value}"))
            .header("x-apikey", self.key.clone())
            .header(ACCEPT, "application/json")
            .send()
            .await;
        let Ok(mut response) = response else {
            return Reply {
                status: None,
                outcome: Outcome::Retry("transport_error"),
            };
        };
        let status = response.status().as_u16();
        let now = super::now();
        let retry_at = response
            .headers()
            .get(RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| {
                value
                    .parse::<u32>()
                    .ok()
                    .map(|seconds| now + i64::from(seconds))
                    .or_else(|| {
                        chrono::DateTime::parse_from_rfc2822(value)
                            .ok()
                            .map(|date| date.timestamp())
                    })
            });
        let body = if matches!(status, 200 | 429) {
            json_body(&mut response).await
        } else {
            None
        };
        Reply {
            status: Some(status),
            outcome: classify(
                status,
                &body.unwrap_or_default(),
                retry_at,
                now,
                kind,
                value,
            ),
        }
    }
}

async fn json_body(response: &mut reqwest::Response) -> Option<Value> {
    const LIMIT: usize = 4 * 1024 * 1024;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > LIMIT {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).ok()
}

fn classify(
    status: u16,
    body: &Value,
    retry_at: Option<i64>,
    now: i64,
    kind: &str,
    value: &str,
) -> Outcome {
    match status {
        200 => {
            let response_type = match kind {
                "ip" => "ip_address",
                "domain" => "domain",
                _ => "file",
            };
            let data = &body["data"];
            let response_id = data["id"].as_str();
            let matching_id = if kind == "ip" {
                response_id
                    .and_then(|ip| ip.parse().ok())
                    .map(super::policy::canonical_ip)
                    == value.parse().ok()
            } else {
                response_id.is_some_and(|actual| actual.eq_ignore_ascii_case(value))
            };
            if data["type"] != response_type || !matching_id || !data["attributes"].is_object() {
                return Outcome::Retry("invalid_report");
            }
            let attributes = &data["attributes"];
            let stats = attributes["last_analysis_stats"]
                .as_object()
                .map(|stats| {
                    [
                        "malicious",
                        "suspicious",
                        "harmless",
                        "undetected",
                        "timeout",
                        "failure",
                        "confirmed-timeout",
                        "type-unsupported",
                    ]
                    .into_iter()
                    .filter_map(|name| stats.get(name)?.as_u64().map(|n| (name.to_owned(), n)))
                    .collect::<BTreeMap<_, _>>()
                })
                .filter(|stats| !stats.is_empty());
            Outcome::Found {
                stats,
                analyzed_at: attributes["last_analysis_date"].as_i64(),
            }
        }
        404 => Outcome::NoReport,
        401 | 403 => Outcome::ConfigurationError,
        429 => {
            let quota = body["error"]["code"] == "QuotaExceededError";
            let code = if quota {
                "QuotaExceededError"
            } else {
                "TooManyRequestsError"
            };
            let earliest = if quota {
                super::next_utc_day(now)
            } else {
                now + 60
            };
            Outcome::RateLimited {
                code,
                until: retry_at.unwrap_or(earliest).max(earliest),
            }
        }
        408 | 500..=599 => Outcome::Retry("temporary_http_error"),
        _ => Outcome::Failed("http_error"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn separates_empty_report_no_report_errors_and_quota() {
        let body = json!({"data":{"type":"ip_address","id":"1.1.1.1","attributes":{
            "last_analysis_stats":{"malicious":0},"last_analysis_date":123456789
        }}});
        assert_eq!(
            classify(200, &body, None, 30, "ip", "1.1.1.1"),
            Outcome::Found {
                stats: Some(BTreeMap::from([("malicious".into(), 0)])),
                analyzed_at: Some(123456789)
            }
        );
        assert_eq!(
            classify(200, &body, None, 30, "ip", "8.8.8.8"),
            Outcome::Retry("invalid_report")
        );
        assert_eq!(
            classify(404, &Value::Null, None, 30, "ip", "1.1.1.1"),
            Outcome::NoReport
        );
        assert_eq!(
            classify(503, &Value::Null, None, 30, "ip", "1.1.1.1"),
            Outcome::Retry("temporary_http_error")
        );
        let quota = json!({"error":{"code":"QuotaExceededError"}});
        assert_eq!(
            classify(429, &quota, None, 30, "ip", "1.1.1.1"),
            Outcome::RateLimited {
                code: "QuotaExceededError",
                until: 86400
            }
        );
    }
}
