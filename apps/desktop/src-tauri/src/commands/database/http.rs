//! Every database provider reaches the network through this module.
//!
//! The webview CSP blocks external fetches and the grid iframe has no network at
//! all, so the only way out of Burette is a `/usr/bin/curl` subprocess - the same
//! pattern `fetch_remote_structure` uses for remote structures. Keeping it in one
//! place means the SSRF guard, the timeout and the response ceiling are applied to
//! every provider rather than remembered per provider.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use burette_core::bounded_process::{self, Limits};

use crate::commands::documents::{public_fetch_addresses, reject_private_fetch_target};

/// Providers answer with tables and small SDF files; anything larger is a sign the
/// query was too broad, and the grid would not enjoy it either.
pub(crate) const MAX_RESPONSE_BYTES: u64 = 48 * 1024 * 1024;

#[derive(Debug)]
pub(crate) enum RequestBody {
    /// No body: a plain GET.
    None,
    /// `multipart/form-data`, which is what ChemSpace expects.
    Multipart(Vec<(String, String)>),
}

#[derive(Debug)]
pub(crate) struct DatabaseRequest {
    pub(crate) url: String,
    pub(crate) body: RequestBody,
    /// Header lines that may be printed in diagnostics.
    pub(crate) headers: Vec<String>,
    /// Header lines carrying credentials. They are handed to curl over stdin so
    /// they never appear in the process table, where every local process can read
    /// them.
    pub(crate) secret_headers: Vec<String>,
    pub(crate) timeout_seconds: u32,
    pub(crate) max_bytes: u64,
}

impl DatabaseRequest {
    pub(crate) fn get(url: impl Into<String>) -> Self {
        Self {
            url: url.into(),
            body: RequestBody::None,
            headers: Vec::new(),
            secret_headers: Vec::new(),
            timeout_seconds: 60,
            max_bytes: MAX_RESPONSE_BYTES,
        }
    }

    pub(crate) fn with_header(mut self, header: impl Into<String>) -> Self {
        self.headers.push(header.into());
        self
    }

    /// A header carrying a credential. It is handed to curl over stdin, never as
    /// an argument, because the argument list of a running process is readable by
    /// other processes.
    pub(crate) fn with_secret_header(mut self, header: impl Into<String>) -> Self {
        self.secret_headers.push(header.into());
        self
    }

    pub(crate) fn with_body(mut self, body: RequestBody) -> Self {
        self.body = body;
        self
    }

    pub(crate) fn with_timeout(mut self, seconds: u32) -> Self {
        self.timeout_seconds = seconds;
        self
    }

    pub(crate) fn with_max_bytes(mut self, max_bytes: u64) -> Self {
        self.max_bytes = max_bytes.min(MAX_RESPONSE_BYTES);
        self
    }
}

pub(crate) const FETCH_CANCELLED: &str = "The request was cancelled";

#[derive(Debug)]
pub(crate) enum FetchError {
    Cancelled,
    HttpStatus { status: u16, message: String },
    Other(String),
}

impl std::fmt::Display for FetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Cancelled => f.write_str(FETCH_CANCELLED),
            Self::HttpStatus { message, .. } | Self::Other(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for FetchError {}

impl From<FetchError> for String {
    fn from(error: FetchError) -> Self {
        error.to_string()
    }
}

/// A redirect chain is the classic way around a URL allow-list, so the hop count
/// is bounded.
const MAX_REDIRECTS: usize = 3;

/// curl reports the redirect target through this marker on stderr, which keeps
/// stdout holding nothing but the response body.
const REDIRECT_MARKER: &str = "burette-redirect:";
const HTTP_STATUS_MARKER: &str = "burette-http-status:";

/// Runs one request and returns the raw response body.
///
/// The URL is validated and resolved before curl starts: only http(s) is allowed,
/// and a host that resolves into a private or loopback range is refused. Redirects
/// are followed by this loop rather than by `--location` precisely so that every
/// hop goes through the same guard - curl's own `--proto-redir` only restricts the
/// scheme, so a public endpoint answering `302 http://169.254.169.254/` would
/// otherwise walk straight past the allow-list.
pub(crate) fn fetch(request: &DatabaseRequest) -> Result<Vec<u8>, String> {
    fetch_cancellable(request, &AtomicBool::new(false))
}

/// [`fetch`] that stops, discarding partial data, once `cancel` is set. The
/// error is [`FETCH_CANCELLED`].
pub(crate) fn fetch_cancellable(
    request: &DatabaseRequest,
    cancel: &AtomicBool,
) -> Result<Vec<u8>, String> {
    fetch_cancellable_detailed(request, cancel).map_err(String::from)
}

fn fetch_cancellable_detailed(
    request: &DatabaseRequest,
    cancel: &AtomicBool,
) -> Result<Vec<u8>, FetchError> {
    let deadline = Instant::now() + Duration::from_secs(u64::from(request.timeout_seconds));
    let origin = validate_request_url(&request.url).map_err(FetchError::Other)?;
    let mut target = origin.clone();
    for _ in 0..=MAX_REDIRECTS {
        // Only the originally requested origin is trusted with the credentials and
        // the body; a redirect elsewhere is replayed as a bare GET, which is what
        // curl itself does for 301/302/303 and for `Authorization` across hosts.
        let trusted = target.origin() == origin.origin();
        if cancel.load(Ordering::Relaxed) {
            return Err(FetchError::Cancelled);
        }
        let (body, redirect) = run_curl(request, &target, trusted, deadline, cancel)?;
        let Some(redirect) = redirect else {
            return Ok(body);
        };
        target = validate_request_url(&redirect).map_err(FetchError::Other)?;
    }
    Err(FetchError::Other(
        "The database request was redirected too many times".to_string(),
    ))
}

/// One hop. Returns the response body and, when the answer was a redirect, its
/// target - unvalidated, because validating it is the caller's loop.
fn run_curl(
    request: &DatabaseRequest,
    target: &url::Url,
    trusted: bool,
    deadline: Instant,
    cancel: &AtomicBool,
) -> Result<(Vec<u8>, Option<String>), FetchError> {
    let max_filesize = request.max_bytes.to_string();
    let addresses = public_fetch_addresses(target, deadline).map_err(FetchError::Other)?;
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Err(FetchError::Other(
            "Database request deadline expired".into(),
        ));
    }
    // curl treats zero as unlimited. The pipe supervisor uses the exact deadline.
    let timeout = format!("{:.3}", remaining.as_secs_f64().max(0.001));
    let mut command = crate::preview::runtime_utils::background_command(
        crate::preview::runtime_utils::curl_program(),
    );
    // No ambient curlrc/proxy may replace the validated destination.
    command.args(["--disable", "--noproxy", "*"]);
    if let Some(pin) = curl_address_pin(target, &addresses) {
        command.args(["--resolve", &pin]);
    }
    command.args([
        "--fail",
        // SMILES in a path segment carries [C@H] and friends; without --globoff
        // curl reads the brackets as a glob range and refuses the URL
        // ("bad range in URL"). The WHATWG url crate leaves [] unencoded in
        // paths, so the URL text legitimately contains them.
        "--globoff",
        "--proto",
        "=http,https",
        "--silent",
        "--show-error",
        "--max-time",
        &timeout,
        "--max-filesize",
        &max_filesize,
        "--user-agent",
        "Burette/1.0",
        "--write-out",
        &format!(
            "%{{stderr}}\n{REDIRECT_MARKER}%{{redirect_url}}\n{HTTP_STATUS_MARKER}%{{http_code}}\n"
        ),
    ]);
    for header in &request.headers {
        command.args(["--header", header]);
    }
    if trusted {
        match &request.body {
            RequestBody::None => {}
            RequestBody::Multipart(fields) => {
                for (key, value) in fields {
                    command.args(["--form-string", &format!("{key}={value}")]);
                }
            }
        }
    }
    let config = if trusted {
        curl_secret_config(&request.secret_headers)
    } else {
        None
    };
    if config.is_some() {
        command.args(["--config", "-"]);
    }
    command.arg(target.as_str());
    let output = bounded_process::run_cancellable(
        &mut command,
        config.as_deref().unwrap_or("").as_bytes(),
        Limits {
            stdout_bytes: request.max_bytes.min(MAX_RESPONSE_BYTES) as usize,
            stderr_bytes: 64 * 1024,
            deadline,
        },
        cancel,
    )
    .map_err(|error| match error.kind() {
        std::io::ErrorKind::Interrupted => FetchError::Cancelled,
        _ => FetchError::Other(format!("Database request failed: {error}")),
    })?;
    let (message, redirect, status) = split_curl_stderr(&String::from_utf8_lossy(&output.stderr));
    if !output.status.success() {
        let error_message = if message.is_empty() {
            format!("The database request failed with status {}", output.status)
        } else {
            message
        };
        return Err(match status {
            Some(code) => FetchError::HttpStatus {
                status: code,
                message: error_message,
            },
            None => FetchError::Other(error_message),
        });
    }
    if output.stdout.len() as u64 > request.max_bytes {
        return Err(FetchError::Other(
            "The database answered with more data than Burette accepts".to_string(),
        ));
    }
    Ok((output.stdout, redirect))
}

fn curl_address_pin(target: &url::Url, addresses: &[std::net::IpAddr]) -> Option<String> {
    if !matches!(target.host(), Some(url::Host::Domain(_))) {
        return None;
    }
    let values = addresses
        .iter()
        .map(|ip| match ip {
            std::net::IpAddr::V4(_) => ip.to_string(),
            std::net::IpAddr::V6(_) => format!("[{ip}]"),
        })
        .collect::<Vec<_>>()
        .join(",");
    Some(format!(
        "{}:{}:{values}",
        target.host_str()?,
        target.port_or_known_default()?
    ))
}

/// Separates curl's diagnostics from the redirect and HTTP status markers `--write-out` appended.
fn split_curl_stderr(stderr: &str) -> (String, Option<String>, Option<u16>) {
    let mut message = String::new();
    let mut redirect = None;
    let mut http_status = None;
    for line in stderr.lines() {
        if let Some(target) = line.strip_prefix(REDIRECT_MARKER) {
            if !target.trim().is_empty() {
                redirect = Some(target.trim().to_string());
            }
        } else if let Some(code) = line.strip_prefix(HTTP_STATUS_MARKER) {
            if let Some(parsed) = parse_http_status(code) {
                http_status = Some(parsed);
            }
        } else {
            message.push_str(line);
            message.push('\n');
        }
    }
    (message.trim().to_string(), redirect, http_status)
}

fn parse_http_status(raw: &str) -> Option<u16> {
    let digits = raw.trim();
    if digits.len() != 3 || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let code = digits
        .bytes()
        .fold(0u16, |acc, byte| acc * 10 + u16::from(byte - b'0'));
    (code >= 100).then_some(code)
}

pub(crate) fn fetch_text(request: &DatabaseRequest) -> Result<String, FetchError> {
    let bytes = fetch_cancellable_detailed(request, &AtomicBool::new(false))?;
    String::from_utf8(bytes)
        .map_err(|_| FetchError::Other("The database answered with invalid UTF-8".to_string()))
}

pub(crate) fn validate_request_url(url: &str) -> Result<url::Url, String> {
    let parsed = url::Url::parse(url.trim()).map_err(|error| format!("Invalid URL: {error}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return Err("Database requests support only http and https URLs".to_string()),
    }
    reject_private_fetch_target(&parsed)?;
    Ok(parsed)
}

/// curl reads `--config -` as a key/value file; quoting a value means escaping
/// backslashes and double quotes. A header holding a newline would smuggle an
/// extra option into that file, so it is refused rather than escaped.
fn curl_secret_config(headers: &[String]) -> Option<String> {
    if headers.is_empty() {
        return None;
    }
    let mut config = String::new();
    for header in headers {
        if header.contains('\n') || header.contains('\r') {
            continue;
        }
        config.push_str("header = \"");
        for character in header.chars() {
            match character {
                '"' => config.push_str("\\\""),
                '\\' => config.push_str("\\\\"),
                _ => config.push(character),
            }
        }
        config.push_str("\"\n");
    }
    (!config.is_empty()).then_some(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expired_chain_deadline_cannot_be_restarted_by_a_hop() {
        let request = DatabaseRequest::get("https://8.8.8.8/").with_timeout(180);
        let target = validate_request_url(&request.url).unwrap();
        // The hop must honor time already consumed by DNS and earlier redirects,
        // even though the original request has a much larger timeout configured.
        assert!(run_curl(
            &request,
            &target,
            true,
            Instant::now(),
            &AtomicBool::new(false)
        )
        .unwrap_err()
        .to_string()
        .contains("deadline expired"));
        assert!(
            fetch(&DatabaseRequest::get("https://dns-must-not-run.invalid/").with_timeout(0))
                .unwrap_err()
                .contains("deadline expired")
        );
    }

    #[test]
    fn only_http_and_https_urls_reach_the_network() {
        assert!(validate_request_url("https://8.8.8.8/status.json").is_ok());
        assert_eq!(
            validate_request_url("file:///etc/passwd").unwrap_err(),
            "Database requests support only http and https URLs"
        );
        assert!(validate_request_url("ftp://example.com/data.csv").is_err());
        assert!(validate_request_url("not a url").is_err());
    }

    #[test]
    fn private_and_loopback_targets_are_refused() {
        for url in [
            "http://localhost:8080/query",
            "http://127.0.0.1/query",
            "http://10.0.0.5/query",
            "http://192.168.1.4/query",
            "http://169.254.169.254/latest/meta-data/",
            "http://[::1]/query",
            "http://0.0.0.0/query",
            "http://127.1/query",
            "http://2130706433/query",
            "http://[::ffff:127.0.0.1]/query",
            "http://[::ffff:10.0.0.1]/query",
            "http://[fc00::1]/query",
            "http://[fe80::1]/query",
            "http://[2002:7f00:1::]/query",
            "http://[2001::1]/query",
            "http://[3fff::1]/query",
            "http://100.64.0.1/query",
            "http://198.18.0.1/query",
            "http://224.0.0.1/query",
        ] {
            assert!(
                validate_request_url(url).is_err(),
                "{url} must not be reachable from a database provider"
            );
        }
    }

    #[test]
    fn resolved_addresses_are_pinned_without_losing_the_tls_hostname() {
        let url = url::Url::parse("https://example.org:8443/structure.sdf").unwrap();
        let addresses = [
            "8.8.8.8".parse().unwrap(),
            "2606:4700:4700::1111".parse().unwrap(),
        ];
        assert_eq!(
            curl_address_pin(&url, &addresses).unwrap(),
            "example.org:8443:8.8.8.8,[2606:4700:4700::1111]"
        );
        assert_eq!(
            curl_address_pin(&url::Url::parse("https://8.8.8.8/").unwrap(), &addresses),
            None
        );
        assert_eq!(
            public_fetch_addresses(
                &url::Url::parse("https://[2606:4700:4700::1111]/").unwrap(),
                Instant::now() + Duration::from_secs(1)
            )
            .unwrap(),
            vec![addresses[1]]
        );
    }

    #[test]
    fn credentials_are_quoted_for_the_curl_configuration_file() {
        let config = curl_secret_config(&["Authorization: Bearer a\"b\\c".to_string()])
            .expect("a secret header produces a configuration");
        assert_eq!(config, "header = \"Authorization: Bearer a\\\"b\\\\c\"\n");
        assert_eq!(curl_secret_config(&[]), None);
    }

    #[test]
    fn credentials_containing_line_breaks_are_dropped_rather_than_escaped() {
        assert_eq!(
            curl_secret_config(&["Authorization: Bearer a\nheader = \"X: y\"".to_string()]),
            None
        );
    }

    #[test]
    fn curl_never_globs_brackets_out_of_a_structure_url() {
        // A SMILES path segment carries [C@H]; curl without --globoff answers
        // "bad range in URL" before any request is made.
        let source = include_str!("http.rs");
        assert!(source.contains("\"--globoff\""));
    }

    #[test]
    fn a_redirect_towards_a_private_service_is_refused_like_any_other_target() {
        // The follow loop hands every hop back to this guard, so the metadata
        // service is unreachable even when the first hop was a public host.
        let (message, redirect, status) =
            split_curl_stderr("\nburette-redirect:http://169.254.169.254/latest/meta-data/\n");
        assert!(message.is_empty());
        assert!(validate_request_url(&redirect.expect("a redirect target")).is_err());
        assert_eq!(status, None);
    }

    #[test]
    fn curl_diagnostics_survive_the_redirect_marker() {
        let (message, redirect, status) = split_curl_stderr(
            "curl: (22) The requested URL returned 404\nburette-redirect:\nburette-http-status:429\n",
        );
        assert_eq!(message, "curl: (22) The requested URL returned 404");
        assert_eq!(redirect, None);
        assert_eq!(status, Some(429));
    }

    #[test]
    fn response_ceilings_never_exceed_the_module_limit() {
        let request = DatabaseRequest::get("https://example.com").with_max_bytes(u64::MAX);
        assert_eq!(request.max_bytes, MAX_RESPONSE_BYTES);
        let smaller = DatabaseRequest::get("https://example.com").with_max_bytes(1024);
        assert_eq!(smaller.max_bytes, 1024);
    }
}
