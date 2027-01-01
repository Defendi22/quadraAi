"""Processamento puro de imagens: recebe os bytes enviados e devolve versões seguras.

O arquivo original nunca é publicado. Tudo é decodificado e codificado de novo, o que descarta
EXIF, localização e qualquer conteúdo escondido no arquivo.
"""

import io
import warnings
from dataclasses import dataclass

from PIL import Image, ImageOps

MAX_BYTES = 10 * 1024 * 1024
MAX_PIXELS = 50_000_000
MIN_SIDE = 32
_WIDTHS = {"photo": (480, 960, 1600), "logo": (160, 320, 640)}
_FAVICONS = (48, 180, 512)
_FORMATS = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}


class RejectedImage(ValueError):
    """A mensagem é mostrada a quem enviou o arquivo."""


@dataclass(frozen=True)
class Variant:
    width: int
    height: int
    mime_type: str
    content: bytes

    @property
    def filename(self) -> str:
        return f"{self.width}.{self.mime_type.removeprefix('image/')}"


@dataclass(frozen=True)
class ProcessedImage:
    width: int
    height: int
    variants: tuple[Variant, ...]


def process(content: bytes, kind: str) -> ProcessedImage:
    image = _open(content)
    if kind == "favicon":
        variants = tuple(_favicon(image, side) for side in _FAVICONS)
    else:
        largest = _WIDTHS[kind][-1]
        # Nunca amplia. Uma imagem pequena mantém a própria largura como maior versão.
        widths = {w for w in _WIDTHS[kind] if w < image.width} | {min(image.width, largest)}
        variants = tuple(_webp(image, width) for width in sorted(widths))
    return ProcessedImage(image.width, image.height, variants)


def _open(content: bytes) -> Image.Image:
    try:
        with warnings.catch_warnings():
            # Acima do limite da biblioteca, o aviso de bomba de descompressão vira erro.
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            # Só lê o cabeçalho. As dimensões são conferidas antes de decodificar.
            image = Image.open(io.BytesIO(content), formats=list(_FORMATS))
            if image.width * image.height > MAX_PIXELS:
                raise RejectedImage("A imagem é grande demais. Envie até 50 megapixels.")
            if min(image.size) < MIN_SIDE:
                raise RejectedImage("A imagem é pequena demais. Envie pelo menos 32 por 32 pixels.")
            image.load()
    except RejectedImage:
        raise
    except Exception as error:  # Arquivo hostil pode falhar de muitas formas no decodificador.
        raise RejectedImage("O arquivo não é uma imagem JPEG, PNG ou WebP válida.") from error
    # Aplica a rotação gravada pela câmera antes de descartar o EXIF.
    upright = ImageOps.exif_transpose(image)
    transparent = upright.mode in ("RGBA", "LA", "PA") or "transparency" in upright.info
    return upright.convert("RGBA" if transparent else "RGB")


def _encode(image: Image.Image, mime_type: str) -> Variant:
    buffer = io.BytesIO()
    clean = Image.new(image.mode, image.size)
    clean.paste(image)
    if mime_type == "image/webp":
        clean.save(buffer, "WEBP", quality=82, method=4)
    else:
        clean.save(buffer, "PNG", optimize=True)
    return Variant(image.width, image.height, mime_type, buffer.getvalue())


def _webp(image: Image.Image, width: int) -> Variant:
    height = max(1, round(image.height * width / image.width))
    resized = image.resize((width, height), Image.Resampling.LANCZOS)
    return _encode(resized, "image/webp")


def _favicon(image: Image.Image, side: int) -> Variant:
    """Quadrado, com sobra transparente. Em PNG, que todos os navegadores aceitam como ícone."""
    fitted = ImageOps.pad(
        image.convert("RGBA"), (side, side), Image.Resampling.LANCZOS, color=(0, 0, 0, 0)
    )
    return _encode(fitted, "image/png")
