use super::super::files;
use anyhow::{bail, Context, Result};
use axum::{
    http::{header, Request},
    Extension, Router,
};
use hyper_util::{rt::TokioIo, service::TowerToHyperService};
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    fs, io,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    path::Path,
    sync::Arc,
    time::Duration,
};
use tokio::{
    net::TcpListener,
    task::{JoinHandle, JoinSet},
};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::host) enum BindAddress {
    DualStack,
    Ip(IpAddr),
}

impl BindAddress {
    fn label(&self) -> String {
        match self {
            Self::DualStack => "::".into(),
            Self::Ip(ip) => ip.to_string(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::host) enum OriginSpec {
    Full(String),
    Host(String),
}

impl OriginSpec {
    fn scheme(&self) -> &str {
        match self {
            Self::Full(origin) => origin.split_once("://").map_or("http", |(scheme, _)| scheme),
            Self::Host(_) => "http",
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(in crate::host) struct Config {
    pub studio_origins: Vec<OriginSpec>,
    pub preview_origins: Vec<String>,
    pub studio_port: Option<u16>,
    pub preview_port: Option<u16>,
    pub bind: Option<BindAddress>,
    pub keep_alive: bool,
}

impl Config {
    pub fn from_env() -> Result<Self> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    pub fn from_lookup(mut lookup: impl FnMut(&str) -> Option<String>) -> Result<Self> {
        let studio_origins = match lookup("MH_STUDIO_ORIGIN") {
            Some(value) if !value.trim().is_empty() => parse_studio_origins(&value)?,
            _ => Vec::new(),
        };
        let preview_origins = match lookup("MH_PREVIEW_ORIGIN") {
            Some(value) if !value.trim().is_empty() => parse_preview_origins(&value)?,
            _ => Vec::new(),
        };
        let studio_port = match lookup("MH_STUDIO_PORT") {
            Some(value) if !value.trim().is_empty() => {
                Some(parse_port("MH_STUDIO_PORT", &value)?)
            }
            _ => None,
        };
        let preview_port = match lookup("MH_PREVIEW_PORT") {
            Some(value) if !value.trim().is_empty() => {
                Some(parse_port("MH_PREVIEW_PORT", &value)?)
            }
            _ => None,
        };
        let bind = match lookup("MH_STUDIO_BIND") {
            Some(value) if !value.trim().is_empty() => Some(parse_bind(&value)?),
            _ => None,
        };
        let keep_alive = match lookup("MH_STUDIO_KEEP_ALIVE") {
            Some(value) => parse_bool("MH_STUDIO_KEEP_ALIVE", &value)?,
            None => false,
        };
        if let (Some(studio), Some(preview)) = (studio_port, preview_port) {
            if studio == preview {
                bail!("MH_STUDIO_PORT and MH_PREVIEW_PORT must be different ports");
            }
        }
        if !preview_origins.is_empty() {
            if studio_origins.is_empty() {
                bail!("MH_PREVIEW_ORIGIN requires MH_STUDIO_ORIGIN");
            }
            if preview_origins.len() != studio_origins.len() {
                bail!("MH_PREVIEW_ORIGIN must have the same number of entries as MH_STUDIO_ORIGIN");
            }
            for (studio, preview) in studio_origins.iter().zip(&preview_origins) {
                let preview_scheme = preview.split_once("://").map_or("", |(scheme, _)| scheme);
                if studio.scheme() != preview_scheme {
                    bail!("MH_PREVIEW_ORIGIN must use the same http/https scheme as its paired MH_STUDIO_ORIGIN");
                }
            }
        }
        Ok(Self {
            studio_origins,
            preview_origins,
            studio_port,
            preview_port,
            bind,
            keep_alive,
        })
    }

    pub fn auto_enable_network(&self) -> bool {
        self.keep_alive
            || !self.studio_origins.is_empty()
            || self.studio_port.is_some()
            || self.preview_port.is_some()
            || self.bind.is_some()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::host) struct AllowedEntry {
    pub origin: String,
    pub preview_origin: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(in crate::host) struct Policy {
    entries: Vec<AllowedEntry>,
}

impl Policy {
    pub fn build(config: &Config, studio_port: u16, preview_port: u16) -> Result<Self> {
        let mut entries = Vec::with_capacity(config.studio_origins.len());
        let mut seen_studio = BTreeSet::new();
        let mut seen_cross_preview = BTreeSet::new();
        for (index, spec) in config.studio_origins.iter().enumerate() {
            let origin = match spec {
                OriginSpec::Full(origin) => origin.clone(),
                OriginSpec::Host(host) => format_http_origin(host, studio_port)?,
            };
            let preview_origin = match config.preview_origins.get(index) {
                Some(preview) => preview.clone(),
                None => match spec {
                    OriginSpec::Host(host) => format_http_origin(host, preview_port)?,
                    OriginSpec::Full(_) => origin.clone(),
                },
            };
            if !seen_studio.insert(origin.clone()) {
                bail!("Duplicate MH_STUDIO_ORIGIN entry: {origin}");
            }
            if preview_origin != origin && !seen_cross_preview.insert(preview_origin.clone()) {
                bail!("Duplicate MH_PREVIEW_ORIGIN entry: {preview_origin}");
            }
            entries.push(AllowedEntry {
                origin,
                preview_origin,
            });
        }
        for entry in &entries {
            if entry.preview_origin != entry.origin && seen_studio.contains(&entry.preview_origin) {
                bail!(
                    "MH_PREVIEW_ORIGIN cannot match a Studio origin: {}",
                    entry.preview_origin
                );
            }
        }
        Ok(Self { entries })
    }

    pub fn has_configured_origins(&self) -> bool {
        !self.entries.is_empty()
    }

    pub fn studio_origins(&self) -> Vec<String> {
        self.entries
            .iter()
            .map(|entry| entry.origin.clone())
            .collect()
    }

    pub fn configured_summary(&self) -> Vec<Value> {
        self.entries
            .iter()
            .map(|entry| {
                json!({
                    "origin": entry.origin,
                    "previewOrigin": entry.preview_origin,
                    "singleOrigin": entry.origin == entry.preview_origin,
                })
            })
            .collect()
    }

    pub fn resolve_studio<B>(&self, request: &Request<B>, socket: &Socket) -> Option<StudioAddress> {
        if let Some(entry) = self.match_request(request, |entry| Some(entry.origin.as_str())) {
            return Some(StudioAddress {
                origin: entry.origin.clone(),
                preview_origin: entry.preview_origin.clone(),
            });
        }
        let origin = format!("http://{}", socket.address);
        if super::has_host_value(request, &origin) {
            return Some(StudioAddress {
                origin,
                preview_origin: format!(
                    "http://{}",
                    SocketAddr::new(socket.address.ip(), socket.other_port)
                ),
            });
        }
        None
    }

    pub fn resolve_preview<B>(
        &self,
        request: &Request<B>,
        socket: &Socket,
        allow_socket_ip: bool,
    ) -> Option<(String, String)> {
        if let Some(entry) = self.match_request(request, |entry| {
            (entry.preview_origin != entry.origin).then_some(entry.preview_origin.as_str())
        }) {
            return Some((entry.preview_origin.clone(), entry.origin.clone()));
        }
        if allow_socket_ip {
            let preview_origin = format!("http://{}", socket.address);
            if super::has_host_value(request, &preview_origin) {
                let parent_origin = format!(
                    "http://{}",
                    SocketAddr::new(socket.address.ip(), socket.other_port)
                );
                return Some((preview_origin, parent_origin));
            }
        }
        None
    }

    fn match_request<B>(
        &self,
        request: &Request<B>,
        selector: impl Fn(&AllowedEntry) -> Option<&str>,
    ) -> Option<&AllowedEntry> {
        if self.entries.is_empty() {
            return None;
        }
        let proto = forwarded_proto(request);
        if let Some(raw_host) = request
            .headers()
            .get(header::HOST)
            .and_then(|value| value.to_str().ok())
        {
            if let Some(entry) = self.match_authority(raw_host, proto, &selector) {
                return Some(entry);
            }
        }
        if let Some(raw_forwarded) = forwarded_host(request) {
            if let Some(entry) = self.match_authority(raw_forwarded, proto, &selector) {
                return Some(entry);
            }
        }
        None
    }

    fn match_authority(
        &self,
        raw_host: &str,
        proto: Option<&str>,
        selector: &impl Fn(&AllowedEntry) -> Option<&str>,
    ) -> Option<&AllowedEntry> {
        if let Some(scheme) = proto {
            let candidate = normalize_authority(scheme, raw_host)?;
            return self
                .entries
                .iter()
                .find(|entry| selector(entry) == Some(candidate.as_str()));
        }
        let http_candidate = normalize_authority("http", raw_host);
        let https_candidate = normalize_authority("https", raw_host);
        let http_match = http_candidate.as_deref().and_then(|candidate| {
            self.entries
                .iter()
                .find(|entry| selector(entry) == Some(candidate))
        });
        let https_match = https_candidate.as_deref().and_then(|candidate| {
            self.entries
                .iter()
                .find(|entry| selector(entry) == Some(candidate))
        });
        http_match.or(https_match)
    }
}

#[derive(Clone)]
pub(in crate::host) struct Socket {
    pub address: SocketAddr,
    pub other_port: u16,
    pub is_preview: bool,
    pub policy: Arc<Policy>,
}

#[derive(Clone)]
pub(in crate::host) struct StudioAddress {
    pub origin: String,
    pub preview_origin: String,
}

impl StudioAddress {
    pub fn origin<'a, B>(request: &'a Request<B>, local: &'a str) -> &'a str {
        request
            .extensions()
            .get::<Self>()
            .map_or(local, |address| &address.origin)
    }

    pub fn receipt(value: &mut Value, local: &str, origin: &str) {
        if origin == local {
            return;
        }
        for key in ["url", "sessionUrl", "studioUrl", "homeUrl", "evidenceUrl"] {
            if let Some(path) = value[key]
                .as_str()
                .and_then(|url| url.strip_prefix(local))
                .filter(|path| path.starts_with('/'))
            {
                value[key] = Value::String(format!("{origin}{path}"));
            }
        }
    }
}

pub(super) struct Server {
    port: u16,
    preview_port: u16,
    bound_ip: IpAddr,
    bind_label: String,
    ipv6: bool,
    policy: Arc<Policy>,
    stop: CancellationToken,
    task: JoinHandle<()>,
}

impl Server {
    pub fn start(
        directory: &Path,
        config: &Config,
        router: Router,
        stop: CancellationToken,
    ) -> Result<Self> {
        let path = directory.join("network-ports.json");
        let stored_ports: [u16; 2] = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .context("Invalid MotionHarness network port record")?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => [0, 0],
            Err(error) => return Err(error.into()),
        };
        let requested_studio = config.studio_port.unwrap_or(stored_ports[0]);
        let requested_preview = config.preview_port.unwrap_or_else(|| {
            if stored_ports[1] == requested_studio {
                0
            } else {
                stored_ports[1]
            }
        });
        let bind_address = config.bind.clone().unwrap_or(BindAddress::DualStack);
        let studio = bind(&bind_address, requested_studio).context(
            "Could not enable Studio network access; retry with --local-only to open on this machine only",
        )?;
        let studio_addr = studio.local_addr()?;
        let port = studio_addr.port();
        let preview_port_request = if requested_preview == port {
            0
        } else {
            requested_preview
        };
        let preview = bind(&bind_address, preview_port_request).context(
            "Could not open the network preview port; retry with --local-only to open on this machine only",
        )?;
        let preview_port = preview.local_addr()?.port();
        if config.studio_port.is_none()
            && config.preview_port.is_none()
            && stored_ports != [port, preview_port]
        {
            files::atomic_json(&path, &[port, preview_port])?;
        }
        let policy = Arc::new(Policy::build(config, port, preview_port)?);
        let bound_ip = studio_addr.ip().to_canonical();
        let bind_label = bind_address.label();
        if policy.has_configured_origins() {
            eprintln!(
                "MotionHarness Studio configured origins: {} (no built-in authentication; protect public domains with a VPN or reverse-proxy auth)",
                policy.studio_origins().join(", ")
            );
        }
        let running = stop.clone();
        let task_policy = policy.clone();
        let task = tokio::spawn(async move {
            let mut connections = JoinSet::new();
            loop {
                let (accepted, other_port, is_preview) = tokio::select! {
                    _ = running.cancelled() => break,
                    _ = connections.join_next(), if !connections.is_empty() => continue,
                    connection = studio.accept() => (connection, preview_port, false),
                    connection = preview.accept() => (connection, port, true),
                };
                match accepted {
                    Ok((stream, _)) => {
                        let Ok(address) = stream.local_addr() else {
                            continue;
                        };
                        let address = SocketAddr::new(address.ip().to_canonical(), address.port());
                        let service =
                            TowerToHyperService::new(router.clone().layer(Extension(Socket {
                                address,
                                other_port,
                                is_preview,
                                policy: task_policy.clone(),
                            })));
                        connections.spawn(async move {
                            let _ = hyper::server::conn::http1::Builder::new()
                                .timer(hyper_util::rt::TokioTimer::new())
                                .serve_connection(TokioIo::new(stream), service)
                                .await;
                        });
                    }
                    Err(error) => {
                        eprintln!("MotionHarness network connection: {error}");
                        tokio::select! { _ = running.cancelled() => break, _ = tokio::time::sleep(Duration::from_secs(1)) => {} }
                    }
                }
            }
            drop((studio, preview));
            connections.shutdown().await;
        });
        Ok(Self {
            port,
            preview_port,
            bound_ip,
            bind_label,
            ipv6: studio_addr.is_ipv6(),
            policy,
            stop,
            task,
        })
    }

    pub async fn stop(self) {
        self.stop.cancel();
        let _ = self.task.await;
    }

    pub fn preview_port(&self) -> u16 {
        self.preview_port
    }

    pub fn status(&self, keep_alive: bool) -> Value {
        let origins = self.origins().unwrap_or_else(|_| self.policy.studio_origins());
        json!({
            "enabled": true,
            "bind": self.bind_label,
            "studioPort": self.port,
            "previewPort": self.preview_port,
            "origins": origins,
            "configuredOrigins": self.policy.configured_summary(),
            "keepAlive": keep_alive,
        })
    }

    pub fn origins(&self) -> Result<Vec<String>> {
        let mut origins = self.policy.studio_origins();
        let mut seen: BTreeSet<String> = origins.iter().cloned().collect();
        if self.bound_ip.is_unspecified() {
            let addresses: BTreeSet<_> = if_addrs::get_if_addrs()?
                .into_iter()
                .map(|iface| iface.ip().to_canonical())
                .filter(|ip| candidate(*ip, self.ipv6))
                .collect();
            for ip in addresses {
                let origin = format!("http://{}", SocketAddr::new(ip, self.port));
                if seen.insert(origin.clone()) {
                    origins.push(origin);
                }
            }
        } else if !self.bound_ip.is_loopback() {
            let origin = format!("http://{}", SocketAddr::new(self.bound_ip, self.port));
            if seen.insert(origin.clone()) {
                origins.push(origin);
            }
        }
        Ok(origins)
    }
}

fn parse_studio_origins(raw: &str) -> Result<Vec<OriginSpec>> {
    let mut specs = Vec::new();
    for item in raw.split(',').map(str::trim).filter(|item| !item.is_empty()) {
        if item.contains("://") {
            specs.push(OriginSpec::Full(parse_full_origin("MH_STUDIO_ORIGIN", item)?));
        } else {
            let parsed = url::Url::parse(&format!("http://{item}"))
                .with_context(|| format!("Invalid MH_STUDIO_ORIGIN entry: {item}"))?;
            validate_origin_url("MH_STUDIO_ORIGIN", item, &parsed)?;
            if parsed.port().is_some() {
                specs.push(OriginSpec::Full(parsed.origin().ascii_serialization()));
            } else {
                let host = parsed
                    .host_str()
                    .with_context(|| format!("Invalid MH_STUDIO_ORIGIN entry: {item}"))?;
                specs.push(OriginSpec::Host(host.to_owned()));
            }
        }
    }
    Ok(specs)
}

fn parse_preview_origins(raw: &str) -> Result<Vec<String>> {
    raw.split(',')
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(|item| parse_full_origin("MH_PREVIEW_ORIGIN", item))
        .collect()
}

fn parse_full_origin(name: &str, raw: &str) -> Result<String> {
    let parsed = url::Url::parse(raw).with_context(|| format!("Invalid {name} entry: {raw}"))?;
    validate_origin_url(name, raw, &parsed)?;
    Ok(parsed.origin().ascii_serialization())
}

fn validate_origin_url(name: &str, raw: &str, url: &url::Url) -> Result<()> {
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        bail!("{name} must be an http/https origin or bare hostname without path, query, or credentials: {raw}");
    }
    Ok(())
}

fn format_http_origin(host: &str, port: u16) -> Result<String> {
    let parsed = url::Url::parse(&format!("http://{host}:{port}"))
        .with_context(|| format!("Invalid Studio host: {host}"))?;
    Ok(parsed.origin().ascii_serialization())
}

fn parse_port(name: &str, raw: &str) -> Result<u16> {
    let port: u16 = raw
        .trim()
        .parse()
        .with_context(|| format!("{name} must be a TCP port number between 1024 and 65535"))?;
    if !super::browser_port_allowed(port) {
        bail!("{name} port {port} is not browser-compatible");
    }
    Ok(port)
}

fn parse_bind(raw: &str) -> Result<BindAddress> {
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case("loopback") || trimmed.eq_ignore_ascii_case("localhost") {
        return Ok(BindAddress::Ip(IpAddr::V4(Ipv4Addr::LOCALHOST)));
    }
    let ip: IpAddr = trimmed
        .parse()
        .with_context(|| format!("MH_STUDIO_BIND must be an IP address or 'loopback': {trimmed}"))?;
    Ok(BindAddress::Ip(ip))
}

fn parse_bool(name: &str, raw: &str) -> Result<bool> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "0" | "false" | "no" => Ok(false),
        "1" | "true" | "yes" => Ok(true),
        _ => bail!("{name} must be 1/0 or true/false"),
    }
}

fn forwarded_proto<B>(request: &Request<B>) -> Option<&'static str> {
    if let Some(value) = request
        .headers()
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
    {
        let first = value.split(',').next().unwrap_or("").trim();
        if first.eq_ignore_ascii_case("https") {
            return Some("https");
        }
        if first.eq_ignore_ascii_case("http") {
            return Some("http");
        }
    }
    if let Some(value) = request
        .headers()
        .get("forwarded")
        .and_then(|value| value.to_str().ok())
    {
        let first = value.split(',').next().unwrap_or("");
        for part in first.split(';') {
            let Some((key, val)) = part.split_once('=') else {
                continue;
            };
            if key.trim().eq_ignore_ascii_case("proto") {
                let proto = val.trim().trim_matches('"');
                if proto.eq_ignore_ascii_case("https") {
                    return Some("https");
                }
                if proto.eq_ignore_ascii_case("http") {
                    return Some("http");
                }
            }
        }
    }
    None
}

fn forwarded_host<B>(request: &Request<B>) -> Option<&str> {
    if let Some(value) = request
        .headers()
        .get("x-forwarded-host")
        .and_then(|value| value.to_str().ok())
    {
        let first = value.split(',').next().unwrap_or("").trim();
        if !first.is_empty() {
            return Some(first);
        }
    }
    if let Some(value) = request
        .headers()
        .get("forwarded")
        .and_then(|value| value.to_str().ok())
    {
        let first = value.split(',').next().unwrap_or("");
        for part in first.split(';') {
            let Some((key, val)) = part.split_once('=') else {
                continue;
            };
            if key.trim().eq_ignore_ascii_case("host") {
                let host = val.trim().trim_matches('"');
                if !host.is_empty() {
                    return Some(host);
                }
            }
        }
    }
    None
}

fn normalize_authority(scheme: &str, raw_host: &str) -> Option<String> {
    let trimmed = raw_host.trim();
    if trimmed.is_empty() || trimmed.contains("://") || trimmed.contains('/') || trimmed.contains('@')
    {
        return None;
    }
    let parsed = url::Url::parse(&format!("{scheme}://{trimmed}")).ok()?;
    if parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.path() != "/"
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return None;
    }
    Some(parsed.origin().ascii_serialization())
}

fn candidate(ip: IpAddr, ipv6: bool) -> bool {
    !ip.is_loopback()
        && !ip.is_unspecified()
        && !ip.is_multicast()
        && match ip {
            IpAddr::V4(ip) => !ip.is_link_local(),
            IpAddr::V6(ip) => ipv6 && !ip.is_unicast_link_local(),
        }
}

fn bind(address: &BindAddress, port: u16) -> Result<TcpListener> {
    if port != 0 && !super::browser_port_allowed(port) {
        bail!("Stored MotionHarness network port is not browser-compatible");
    }
    for _ in 0..128 {
        let listener = bind_tcp(address, port)
            .with_context(|| format!("Could not listen on {} (port {port})", address.label()))?;
        if super::browser_port_allowed(listener.local_addr()?.port()) {
            return Ok(listener);
        }
    }
    bail!("Could not allocate a browser-compatible network port")
}

fn bind_tcp(address: &BindAddress, port: u16) -> io::Result<TcpListener> {
    use socket2::{Domain, Protocol, Socket, Type};
    let (socket, addr) = match address {
        BindAddress::DualStack => {
            let ipv6 = Socket::new(Domain::IPV6, Type::STREAM, Some(Protocol::TCP)).and_then(
                |socket| {
                    socket.set_only_v6(false)?;
                    Ok(socket)
                },
            );
            match ipv6 {
                Ok(socket) => (socket, SocketAddr::new(Ipv6Addr::UNSPECIFIED.into(), port)),
                Err(_) => (
                    Socket::new(Domain::IPV4, Type::STREAM, Some(Protocol::TCP))?,
                    SocketAddr::new(Ipv4Addr::UNSPECIFIED.into(), port),
                ),
            }
        }
        BindAddress::Ip(IpAddr::V4(ip)) => (
            Socket::new(Domain::IPV4, Type::STREAM, Some(Protocol::TCP))?,
            SocketAddr::new((*ip).into(), port),
        ),
        BindAddress::Ip(IpAddr::V6(ip)) => {
            let socket = Socket::new(Domain::IPV6, Type::STREAM, Some(Protocol::TCP))?;
            if ip.is_unspecified() {
                let _ = socket.set_only_v6(false);
            }
            (socket, SocketAddr::new((*ip).into(), port))
        }
    };
    #[cfg(unix)]
    socket.set_reuse_address(true)?;
    socket.set_nonblocking(true)?;
    socket.bind(&addr.into())?;
    socket.listen(1024)?;
    TcpListener::from_std(socket.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn config_from(pairs: &[(&str, &str)]) -> Result<Config> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect();
        Config::from_lookup(|name| map.get(name).cloned())
    }

    fn socket_with(policy: Policy, is_preview: bool) -> Socket {
        Socket {
            address: SocketAddr::new(
                IpAddr::V4(Ipv4Addr::new(192, 168, 1, 10)),
                if is_preview { 18081 } else { 18080 },
            ),
            other_port: if is_preview { 18080 } else { 18081 },
            is_preview,
            policy: Arc::new(policy),
        }
    }

    #[test]
    fn only_reports_browser_usable_network_addresses() {
        for ip in [
            "127.0.0.1",
            "169.254.50.24",
            "0.0.0.0",
            "::",
            "::1",
            "fe80::abcd",
            "ff01::1",
        ] {
            assert!(!candidate(ip.parse().unwrap(), true), "{ip}");
        }
        for ip in ["192.168.1.10", "10.7.0.2", "fd00::4", "2001:db8::42"] {
            assert!(candidate(ip.parse().unwrap(), true), "{ip}");
        }
        assert!(!candidate("fd00::4".parse().unwrap(), false));
    }

    #[test]
    fn parses_origins_ports_bind_and_keep_alive() -> Result<()> {
        let cfg = config_from(&[
            ("MH_STUDIO_ORIGIN", "https://MH.Example.com/, nas.local"),
            ("MH_STUDIO_PORT", "18080"),
            ("MH_PREVIEW_PORT", "18081"),
            ("MH_STUDIO_BIND", "loopback"),
            ("MH_STUDIO_KEEP_ALIVE", "1"),
        ])?;
        assert!(cfg.auto_enable_network());
        assert_eq!(cfg.studio_port, Some(18080));
        assert_eq!(cfg.preview_port, Some(18081));
        assert_eq!(cfg.bind, Some(BindAddress::Ip(IpAddr::V4(Ipv4Addr::LOCALHOST))));
        assert!(cfg.keep_alive);
        let policy = Policy::build(&cfg, 18080, 18081)?;
        assert_eq!(
            policy.entries,
            vec![
                AllowedEntry {
                    origin: "https://mh.example.com".into(),
                    preview_origin: "https://mh.example.com".into(),
                },
                AllowedEntry {
                    origin: "http://nas.local:18080".into(),
                    preview_origin: "http://nas.local:18081".into(),
                },
            ]
        );
        Ok(())
    }

    #[test]
    fn rejects_invalid_network_configuration() {
        assert!(config_from(&[("MH_STUDIO_ORIGIN", "https://mh.example.com/sub")]).is_err());
        assert!(config_from(&[("MH_STUDIO_ORIGIN", "ftp://mh.example.com")]).is_err());
        assert!(config_from(&[("MH_PREVIEW_ORIGIN", "https://p.example.com")]).is_err());
        assert!(config_from(&[
            ("MH_STUDIO_ORIGIN", "https://mh.example.com"),
            ("MH_PREVIEW_ORIGIN", "http://p.example.com"),
        ])
        .is_err());
        assert!(config_from(&[
            ("MH_STUDIO_PORT", "18080"),
            ("MH_PREVIEW_PORT", "18080"),
        ])
        .is_err());
        assert!(config_from(&[("MH_STUDIO_PORT", "80")]).is_err());
        assert!(config_from(&[("MH_STUDIO_BIND", "not-an-ip")]).is_err());
        assert!(config_from(&[("MH_STUDIO_KEEP_ALIVE", "maybe")]).is_err());
    }

    #[test]
    fn resolves_direct_proxy_single_and_dual_domain_origins() -> Result<()> {
        let single_cfg = config_from(&[("MH_STUDIO_ORIGIN", "https://mh.example.com")])?;
        let single_policy = Policy::build(&single_cfg, 18080, 18081)?;
        let studio_sock = socket_with(single_policy.clone(), false);

        let via_host = Request::builder()
            .header(header::HOST, "MH.Example.com:443")
            .header("x-forwarded-proto", "https")
            .body(())
            .unwrap();
        let resolved = single_policy.resolve_studio(&via_host, &studio_sock).unwrap();
        assert_eq!(resolved.origin, "https://mh.example.com");
        assert_eq!(resolved.preview_origin, "https://mh.example.com");

        let via_xfh = Request::builder()
            .header(header::HOST, "127.0.0.1:18080")
            .header("x-forwarded-host", "mh.example.com, proxy.internal")
            .header("x-forwarded-proto", "https, http")
            .body(())
            .unwrap();
        let resolved = single_policy.resolve_studio(&via_xfh, &studio_sock).unwrap();
        assert_eq!(resolved.origin, "https://mh.example.com");

        let via_host_no_proto = Request::builder()
            .header(header::HOST, "mh.example.com")
            .body(())
            .unwrap();
        assert_eq!(
            single_policy
                .resolve_studio(&via_host_no_proto, &studio_sock)
                .unwrap()
                .origin,
            "https://mh.example.com"
        );

        let rejected = Request::builder()
            .header(header::HOST, "evil.invalid")
            .header("x-forwarded-proto", "https")
            .body(())
            .unwrap();
        assert!(single_policy.resolve_studio(&rejected, &studio_sock).is_none());

        let dual_cfg = config_from(&[
            ("MH_STUDIO_ORIGIN", "https://mh.example.com"),
            ("MH_PREVIEW_ORIGIN", "https://preview.example.com"),
        ])?;
        let dual_policy = Policy::build(&dual_cfg, 18080, 18081)?;
        let preview_sock = socket_with(dual_policy.clone(), true);
        let preview_req = Request::builder()
            .header(header::HOST, "preview.example.com")
            .header("x-forwarded-proto", "https")
            .body(())
            .unwrap();
        assert_eq!(
            dual_policy.resolve_preview(&preview_req, &preview_sock, true),
            Some((
                "https://preview.example.com".into(),
                "https://mh.example.com".into()
            ))
        );
        assert_eq!(
            dual_policy.resolve_preview(&preview_req, &studio_sock, false),
            Some((
                "https://preview.example.com".into(),
                "https://mh.example.com".into()
            ))
        );
        Ok(())
    }
}
