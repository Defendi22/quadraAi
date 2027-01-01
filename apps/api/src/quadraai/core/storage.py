"""Armazenamento de arquivos compatível com S3.

Assinar uma URL é um cálculo local. Todo o resto usa a rede, então só pode ser chamado fora de
uma transação do banco: no worker ou na linha de comando.
"""

import json
from functools import lru_cache
from typing import TYPE_CHECKING, Any

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

from quadraai.core.config import get_settings

if TYPE_CHECKING:
    from mypy_boto3_s3 import S3Client

UPLOAD_SECONDS = 600
_IMMUTABLE = "public, max-age=31536000, immutable"


@lru_cache
def _client(endpoint_url: str) -> S3Client:
    settings = get_settings()
    return boto3.client(
        "s3",
        endpoint_url=endpoint_url,
        region_name=settings.s3_region,
        aws_access_key_id=settings.s3_access_key.get_secret_value(),
        aws_secret_access_key=settings.s3_secret_key.get_secret_value(),
        config=Config(
            signature_version="s3v4",
            s3={"addressing_style": "path"},
            connect_timeout=5,
            read_timeout=30,
            retries={"max_attempts": 3},
        ),
    )


def _internal() -> S3Client:
    return _client(get_settings().s3_endpoint_url)


def signed_upload_url(key: str, *, mime_type: str, size_bytes: int) -> str:
    """URL para um único PUT. Tipo e tamanho fazem parte da assinatura."""
    settings = get_settings()
    return _client(settings.s3_public_endpoint_url).generate_presigned_url(
        "put_object",
        Params={
            "Bucket": settings.s3_uploads_bucket,
            "Key": key,
            "ContentType": mime_type,
            "ContentLength": size_bytes,
        },
        ExpiresIn=UPLOAD_SECONDS,
    )


def read_upload(key: str, *, max_bytes: int) -> bytes | None:
    """Conteúdo enviado, ou None se nada chegou ou se passa do limite."""
    try:
        found = _internal().get_object(Bucket=get_settings().s3_uploads_bucket, Key=key)
    except ClientError as error:
        if error.response["Error"]["Code"] in ("NoSuchKey", "404"):
            return None
        raise
    with found["Body"] as body:
        if found["ContentLength"] > max_bytes:
            return None
        return body.read()


def publish_media(key: str, content: bytes, mime_type: str) -> None:
    _internal().put_object(
        Bucket=get_settings().s3_media_bucket,
        Key=key,
        Body=content,
        ContentType=mime_type,
        # O nome nunca é reaproveitado, então pode ficar guardado para sempre.
        CacheControl=_IMMUTABLE,
    )


def delete_upload(key: str) -> None:
    _internal().delete_object(Bucket=get_settings().s3_uploads_bucket, Key=key)


def delete_media(keys: list[str]) -> None:
    for key in keys:
        _internal().delete_object(Bucket=get_settings().s3_media_bucket, Key=key)


def media_url(key: str) -> str:
    return f"{get_settings().media_public_url}/{key}"


def bootstrap_buckets() -> None:
    """Cria os dois buckets e libera a leitura só do de mídia. Pode ser repetido."""
    settings = get_settings()
    client = _internal()
    # A AWS recusa a região padrão neste campo e exige as outras.
    region = settings.s3_region
    place: Any = (
        {}
        if region == "us-east-1"
        else {"CreateBucketConfiguration": {"LocationConstraint": region}}
    )
    for bucket in (settings.s3_uploads_bucket, settings.s3_media_bucket):
        try:
            client.create_bucket(Bucket=bucket, **place)
        except ClientError as error:
            if error.response["Error"]["Code"] != "BucketAlreadyOwnedByYou":
                raise
    client.put_bucket_policy(
        Bucket=settings.s3_media_bucket,
        Policy=json.dumps(
            {
                "Version": "2012-10-17",
                "Statement": [
                    {
                        "Effect": "Allow",
                        "Principal": "*",
                        "Action": "s3:GetObject",
                        "Resource": f"arn:aws:s3:::{settings.s3_media_bucket}/*",
                    }
                ],
            }
        ),
    )
