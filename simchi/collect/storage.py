"""Append-only object storage: local directory or S3-compatible bucket.

URL forms: a path or file:///path (LocalStorage); s3://bucket/prefix (S3Storage; endpoint from S3_ENDPOINT_URL for
non-AWS providers, credentials from the usual AWS_* variables, boto3 required: pip install -e ".[s3]").
"""
from __future__ import annotations

import hashlib
import os
import shutil
from pathlib import Path


class Exists(Exception):
    """put_new on a name that is already stored."""


class Storage:
    def exists(self, name: str) -> bool: raise NotImplementedError
    def list(self, prefix: str = "") -> list[str]: raise NotImplementedError
    def get(self, name: str, dest: Path) -> Path: raise NotImplementedError
    def _put(self, name: str, src: Path) -> None: raise NotImplementedError

    def put_new(self, name: str, src: Path) -> bool:
        """Store src under name if nothing is stored there. Returns False (and stores nothing) if it exists."""
        if self.exists(name):
            return False
        try:
            self._put(name, Path(src))
        except Exists:
            return False
        return True


def _clean(name: str) -> str:
    parts = [p for p in name.replace("\\", "/").split("/") if p]
    if not parts or any(p in (".", "..") for p in parts):
        raise ValueError(f"bad object name {name!r}")
    return "/".join(parts)


class LocalStorage(Storage):
    def __init__(self, root):
        self.root = Path(root)

    def _path(self, name):
        return self.root / _clean(name)

    def exists(self, name):
        return self._path(name).exists()

    def list(self, prefix=""):
        if not self.root.exists():
            return []
        out = [str(p.relative_to(self.root)).replace(os.sep, "/") for p in self.root.rglob("*") if p.is_file() and not p.name.endswith(".part")]
        return sorted(n for n in out if n.startswith(prefix))

    def get(self, name, dest):
        dest = Path(dest)
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(self._path(name), dest)
        return dest

    def _put(self, name, src):
        p = self._path(name)
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_name(p.name + ".part")
        shutil.copyfile(src, tmp)
        try:
            os.link(tmp, p)          # atomic and fails if p exists: never replaces
        except FileExistsError:
            raise Exists(name)
        finally:
            tmp.unlink()


class S3Storage(Storage):
    def __init__(self, bucket: str, prefix: str = "", client=None):
        if client is None:
            import boto3
            client = boto3.client("s3", endpoint_url=os.environ.get("S3_ENDPOINT_URL") or None)
        self.c, self.bucket, self.prefix = client, bucket, prefix.strip("/")

    def _key(self, name):
        n = _clean(name)
        return f"{self.prefix}/{n}" if self.prefix else n

    def exists(self, name):
        try:
            self.c.head_object(Bucket=self.bucket, Key=self._key(name))
            return True
        except Exception as e:
            code = str(getattr(e, "response", {}).get("Error", {}).get("Code", ""))
            if code in ("404", "NoSuchKey", "NotFound"):
                return False
            raise

    def list(self, prefix=""):
        out, kw = [], {"Bucket": self.bucket, "Prefix": self._key(prefix) if prefix else (self.prefix + "/" if self.prefix else "")}
        while True:
            r = self.c.list_objects_v2(**kw)
            for o in r.get("Contents", []):
                k = o["Key"]
                out.append(k[len(self.prefix) + 1:] if self.prefix else k)
            if not r.get("IsTruncated"):
                return sorted(out)
            kw["ContinuationToken"] = r["NextContinuationToken"]

    def get(self, name, dest):
        dest = Path(dest)
        dest.parent.mkdir(parents=True, exist_ok=True)
        self.c.download_file(self.bucket, self._key(name), str(dest))
        return dest

    def _put(self, name, src):
        data = Path(src).read_bytes()
        try:   # conditional write where the provider supports it; exists() was checked just before otherwise
            self.c.put_object(Bucket=self.bucket, Key=self._key(name), Body=data, IfNoneMatch="*",
                              ChecksumSHA256=__import__("base64").b64encode(hashlib.sha256(data).digest()).decode())
        except Exception as e:
            code = str(getattr(e, "response", {}).get("Error", {}).get("Code", ""))
            if code in ("PreconditionFailed", "412", "ConditionalRequestConflict"):
                raise Exists(name)
            raise


def open_storage(url: str) -> Storage:
    if url.startswith("s3://"):
        bucket, _, prefix = url[5:].partition("/")
        return S3Storage(bucket, prefix)
    if url.startswith("file://"):
        url = url[7:]
    return LocalStorage(url)


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()
