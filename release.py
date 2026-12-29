"""Build-time signing only. Keep the private key outside the app and source tree."""
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from updater import MAGIC, TRAILER, VERSION, signed_message


def sign(exe):
    key_file = Path.home() / '.moyu-reader' / 'release-key.pem'
    if not key_file.exists():
        key_file.parent.mkdir(mode=0o700, exist_ok=True)
        with key_file.open('xb') as out:
            out.write(Ed25519PrivateKey.generate().private_bytes(
                serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                serialization.NoEncryption()))
        print('Back up this private key securely:', key_file)
    key = serialization.load_pem_private_key(key_file.read_bytes(), password=None)
    public = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    payload = Path(exe).read_bytes()
    if payload[-TRAILER.size:][:8] == MAGIC:
        payload = payload[:-TRAILER.size]
    signature = key.sign(signed_message(VERSION, payload))
    Path(exe).write_bytes(payload + TRAILER.pack(MAGIC, public, signature))
