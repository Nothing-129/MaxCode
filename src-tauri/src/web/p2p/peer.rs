use super::{Command, FileInput, OfferTarget, Transfer};
use std::{
    net::SocketAddr,
    time::{Duration, Instant},
};
use str0m::{
    change::SdpOffer,
    channel::ChannelId,
    net::{Protocol, Receive},
    Candidate, Event, Input, Output, Rtc,
};
use tokio::{net::UdpSocket, sync::mpsc};
use uuid::Uuid;

// ICE-lite: only reply to authenticated checks from the browser. In particular,
// don't ask the server to probe arbitrary addresses from a supplied SDP.
pub(super) fn valid_offer(sdp: &str) -> bool {
    let mut media = sdp.lines().filter(|s| s.starts_with("m="));
    sdp.len() <= 16384
        && media
            .next()
            .is_some_and(|s| s.starts_with("m=application "))
        && media.next().is_none()
        && sdp.lines().any(|s| s.starts_with("a=fingerprint:sha-256 "))
        && !sdp.contains("a=candidate:")
}
pub(super) struct Peer {
    id: Uuid,
    rtc: Rtc,
    addresses: Vec<SocketAddr>,
    auxiliary: bool,
    channel: Option<ChannelId>,
    transfer: Option<Transfer>,
    file: Option<(Uuid, FileInput)>,
    expires: Instant,
    wake: Instant,
}
impl Peer {
    pub(super) fn new(sdp: &str, addresses: &[SocketAddr]) -> Option<(Self, String)> {
        let now = Instant::now();
        let offer = SdpOffer::from_sdp_string(sdp).ok()?;
        let mut rtc = Rtc::builder()
            .set_ice_lite(true)
            .set_fingerprint_verification(true)
            .build(now);
        // All advertised routes terminate on the same wildcard UDP socket.
        // Give each interface a separate foundation and prefer LAN over WAN.
        addresses.first()?;
        for (index, address) in addresses.iter().enumerate() {
            let priority = 2_130_706_431 - index * 256;
            let candidate = Candidate::from_sdp_string(&format!(
                "candidate:{} 1 udp {priority} {} {} typ host",
                index + 1,
                address.ip(),
                address.port()
            ))
            .ok()?;
            rtc.add_local_candidate(candidate)?;
        }
        let answer = rtc.sdp_api().accept_offer(offer).ok()?.to_sdp_string();
        Some((
            Self {
                id: Uuid::new_v4(),
                rtc,
                addresses: addresses.to_vec(),
                auxiliary: false,
                channel: None,
                transfer: None,
                file: None,
                expires: now + Duration::from_secs(25),
                wake: now,
            },
            answer,
        ))
    }
    fn from_offer(sdp: &str, target: OfferTarget, peers: &mut [Peer]) -> Option<(Self, String)> {
        let (peer, id) = match target {
            OfferTarget::New(addresses) => return Self::new(sdp, &addresses),
            OfferTarget::Upload { peer, id } => (peer, id),
        };
        let parent = peers.iter_mut().find(|p| p.id == peer && !p.auxiliary)?;
        let (active, input) = parent.file.as_mut()?;
        if *active != id || input.frames.is_closed() || input.secondary.is_none() {
            return None;
        }
        let (mut child, answer) = Self::new(sdp, &parent.addresses)?;
        child.auxiliary = true;
        child.file = Some((
            id,
            FileInput {
                frames: input.secondary.take()?,
                secondary: None,
                packets: input.packets.clone(),
            },
        ));
        Some((child, answer))
    }

    fn pump(&mut self) -> Option<()> {
        let Some(t) = self.transfer.as_mut() else {
            return Some(());
        };
        let mut channel = self.rtc.channel(self.channel?)?;
        // Ordered reliable messages: request UUID followed by the next slice.
        // An empty slice marks EOF. Only one response per peer at a time.
        while channel.buffered_amount() < 128 * 1024 {
            let n = t.bytes.len().min(16 * 1024 - 16);
            let mut msg = Vec::with_capacity(n + 16);
            msg.extend_from_slice(t.id.as_bytes());
            msg.extend_from_slice(&t.bytes[..n]);
            if !channel.write(true, &msg).ok()? {
                break;
            }
            if n == 0 {
                self.transfer = None;
                break;
            }
            t.bytes = t.bytes.slice(n..);
        }
        Some(())
    }
    async fn poll(&mut self, socket: &UdpSocket) -> Option<()> {
        self.pump()?;
        loop {
            match self.rtc.poll_output().ok()? {
                Output::Timeout(next) => {
                    self.wake = next;
                    return Some(());
                }
                Output::Transmit(t) => {
                    socket.send_to(&t.contents, t.destination).await.ok()?;
                }
                Output::Event(Event::ChannelOpen(id, label))
                    if label == "maxcode-read-v1" && self.channel.is_none() =>
                {
                    self.channel = Some(id);
                    self.rtc
                        .channel(id)?
                        .set_buffered_amount_low_threshold(64 * 1024);
                    self.expires = Instant::now() + Duration::from_secs(1800);
                }
                Output::Event(Event::ChannelBufferedAmountLow(_)) => self.pump()?,
                // Synthetic ping/upload probes only. Discard the payload and
                // acknowledge its nonce. Business frames always have >=16 bytes.
                Output::Event(Event::ChannelData(frame))
                    if Some(frame.id) == self.channel
                        && frame.binary
                        && matches!(frame.data.len(), 16 | 16384)
                        && frame.data.starts_with(b"MCPROBE1") =>
                {
                    self.rtc
                        .channel(frame.id)?
                        .write(true, &frame.data[8..16])
                        .ok()?;
                }
                Output::Event(Event::ChannelData(frame))
                    if Some(frame.id) == self.channel
                        && frame.binary
                        && (16..=16384).contains(&frame.data.len()) =>
                {
                    // A late packet from a cancelled file must not affect another transfer.
                    if let Some((id, tx)) = &self.file {
                        if frame.data.starts_with(id.as_bytes())
                            && tx
                                .frames
                                .try_send(axum::body::Bytes::copy_from_slice(&frame.data[16..]))
                                .is_err()
                        {
                            self.file = None;
                        }
                    }
                }
                Output::Event(
                    Event::ChannelOpen(..)
                    | Event::ChannelClose(_)
                    | Event::Closed
                    | Event::ChannelData(_),
                ) => return None,
                Output::Event(Event::IceConnectionStateChange(s)) if s.is_disconnected() => {
                    return None
                }
                _ => {}
            }
        }
    }
}

pub(super) async fn run(socket: UdpSocket, mut rx: mpsc::Receiver<Command>) {
    let mut peers = Vec::<Peer>::new();
    let mut buf = [0; 2048];
    let mut idle_until = Instant::now() + Duration::from_secs(12);
    loop {
        let now = Instant::now();
        peers.retain(|p| {
            p.expires > now
                && p.rtc.is_alive()
                && (!p.auxiliary
                    || p.file
                        .as_ref()
                        .is_some_and(|(_, input)| !input.frames.is_closed()))
        });
        if !peers.is_empty() {
            idle_until = now + Duration::from_secs(5);
        }
        let next = peers
            .iter()
            .map(|p| p.wake.min(p.expires))
            .min()
            .unwrap_or(idle_until);
        let index = tokio::select! {
            cmd = rx.recv() => match cmd {
                None => break,
                Some(Command::Offer(sdp, target, answer)) => {
                    if peers.len() >= 8 { continue; }
                    let Some((peer, sdp)) = Peer::from_offer(&sdp, target, &mut peers) else { continue };
                    if answer.send((peer.id, sdp)).is_err() { continue; }
                    peers.push(peer);
                    peers.len() - 1
                }
                Some(Command::File(peer, id, tx, ack)) => {
                    let Some(p) = peers.iter_mut().find(|p| {
                        !p.auxiliary && p.id == peer && p.channel.is_some()
                            && p.transfer.is_none()
                            && p.file.as_ref().is_none_or(|(_, input)| input.frames.is_closed())
                    }) else { continue };
                    p.file = Some((id,tx));
                    let _ = ack.send(());
                    continue;
                }
                Some(Command::Transfer(peer, transfer, ack)) => {
                    let Some(i) = peers.iter().position(|p| {
                        !p.auxiliary && p.id == peer && p.channel.is_some() && p.transfer.is_none()
                    }) else { continue };
                    if ack.send(true).is_err() { continue; }
                    peers[i].transfer = Some(transfer);
                    i
                }
            },
            result = socket.recv_from(&mut buf) => {
                let Ok((n, source)) = result else { break };
                let Some(first) = peers.first() else { continue };
                let Ok(packet) = Receive::new(Protocol::Udp, source, first.addresses[0], &buf[..n]) else {
                    continue;
                };
                let now = Instant::now();
                let mut input = Input::Receive(now, packet);
                let Some(i) = peers.iter().position(|p| {
                    if let Input::Receive(_, packet) = &mut input {
                        packet.destination = p.addresses[0];
                    }
                    p.rtc.accepts(&input)
                }) else { continue };
                // Only DTLS application data, excluding ICE checks and handshakes.
                if buf[0] == 23 && peers[i].channel.is_some() {
                    if let Some((_, file)) = &peers[i].file {
                        if !file.frames.is_closed() {
                            file.packets.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        }
                    }
                }
                let _ = peers[i].rtc.handle_input(input);
                i
            },
            _ = tokio::time::sleep_until(next.into()) => {
                if peers.is_empty() { break; }
                let now = Instant::now();
                let Some(i) = peers.iter().position(|p| p.wake <= now) else { continue };
                if peers[i].rtc.handle_input(Input::Timeout(now)).is_err() {
                    peers.swap_remove(i);
                    continue;
                }
                i
            }
        };
        if peers[index].poll(&socket).await.is_none() {
            peers.swap_remove(index);
        }
    }
}
