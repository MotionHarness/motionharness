//! A switchable browser listener and its read-only Standard preview origin.
//! Keep the loopback socket alive so a network change cannot interrupt the CLI,
//! local Studio pages, or the host's rendering browsers.
use super::super::files;
use anyhow::{bail, Context, Result};
use axum::{http::Request, Extension, Router};
use hyper_util::{rt::TokioIo, service::TowerToHyperService};
use serde_json::Value;
use std::{
    collections::BTreeSet,
    fs, io,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    path::Path,
    time::Duration,
};
use tokio::{
    net::TcpListener,
    task::{JoinHandle, JoinSet},
};
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
pub(in crate::host) struct Socket {
    pub address: SocketAddr,
    pub other_port: u16,
    pub is_preview: bool,
}

/// Set only after the network listener has checked Host and Origin against its
/// actual socket address, not a client-supplied forwarding or Host header.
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
    ipv6: bool,
    stop: CancellationToken,
    task: JoinHandle<()>,
}

impl Server {
    pub fn start(directory: &Path, router: Router, stop: CancellationToken) -> Result<Self> {
        let path = directory.join("network-ports.json");
        let ports: [u16; 2] = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .context("Invalid MotionHarness network port record")?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => [0, 0],
            Err(error) => return Err(error.into()),
        };
        let studio = bind(ports[0]).context("Could not enable Studio network access; retry with --local-only to open on this machine only")?;
        let preview = bind(ports[1]).context("Could not open the network preview port; retry with --local-only to open on this machine only")?;
        let studio_addr = studio.local_addr()?;
        let (port, preview_port) = (studio_addr.port(), preview.local_addr()?.port());
        if ports != [port, preview_port] {
            files::atomic_json(&path, &[port, preview_port])?;
        }
        let running = stop.clone();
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
            // Wait for existing keep-alive/streaming connections to close too.
            connections.shutdown().await;
        });
        Ok(Self {
            port,
            preview_port,
            ipv6: studio_addr.is_ipv6(),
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

    pub fn origins(&self) -> Result<Vec<String>> {
        let addresses: BTreeSet<_> = if_addrs::get_if_addrs()?
            .into_iter()
            .map(|iface| iface.ip().to_canonical())
            .filter(|ip| candidate(*ip, self.ipv6))
            .collect();
        Ok(addresses
            .into_iter()
            .map(|ip| format!("http://{}", SocketAddr::new(ip, self.port)))
            .collect())
    }
}

fn candidate(ip: IpAddr, ipv6: bool) -> bool {
    !ip.is_loopback()
        && !ip.is_unspecified()
        && !ip.is_multicast()
        && match ip {
            IpAddr::V4(ip) => !ip.is_link_local(),
            IpAddr::V6(ip) => ipv6 && !ip.is_unicast_link_local(), // Zone IDs are not supported by browsers.
        }
}

fn bind(port: u16) -> Result<TcpListener> {
    if port != 0 && !super::browser_port_allowed(port) {
        bail!("Stored MotionHarness network port is not browser-compatible");
    }
    for _ in 0..128 {
        let listener = bind_tcp(port)
            .with_context(|| format!("Could not listen on network interfaces (port {port})"))?;
        if super::browser_port_allowed(listener.local_addr()?.port()) {
            return Ok(listener);
        }
    }
    bail!("Could not allocate a browser-compatible network port")
}

fn bind_tcp(port: u16) -> io::Result<TcpListener> {
    use socket2::{Domain, Protocol, Socket, Type};
    let ipv6 = Socket::new(Domain::IPV6, Type::STREAM, Some(Protocol::TCP)).and_then(|socket| {
        socket.set_only_v6(false)?;
        Ok(socket)
    });
    let (socket, addr) = match ipv6 {
        Ok(socket) => (socket, SocketAddr::new(Ipv6Addr::UNSPECIFIED.into(), port)),
        Err(_) => (
            Socket::new(Domain::IPV4, Type::STREAM, Some(Protocol::TCP))?,
            SocketAddr::new(Ipv4Addr::UNSPECIFIED.into(), port),
        ),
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
}
