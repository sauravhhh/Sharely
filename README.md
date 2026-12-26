# Sharely

Share text, passwords and files directly between two devices with a 5-digit room code, QR/link and host approval. Peer to peer with WebRTC; nothing is saved on a server.

Production safeguards: verification code matching, room and approval expiry, join-attempt limit, input and 50 MB file limits, delivery acknowledgements, file SHA-256 verification, heartbeat, backpressure handling and a restrictive Content Security Policy. The QR code is shown for the other device camera; Sharely does not request camera access.

Limits: PeerJS public signaling and WebRTC connectivity are external dependencies. A 5-digit code is convenient but must stay private; host approval and verification matching are required before any data is accepted.
