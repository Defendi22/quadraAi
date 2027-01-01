"""Regras puras dos dados da arena: documentos, cores, telefones e redes."""

import re
from urllib.parse import quote, urlsplit

_CNPJ_WEIGHTS = (6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2)


def _digit(total: int) -> int:
    rest = total % 11
    return 0 if rest < 2 else 11 - rest


def is_cpf(value: str) -> bool:
    if not re.fullmatch(r"\d{11}", value) or len(set(value)) == 1:
        return False
    numbers = [int(c) for c in value]
    return all(
        _digit(sum(n * w for n, w in zip(numbers, range(size + 1, 1, -1), strict=False)))
        == numbers[size]
        for size in (9, 10)
    )


def is_cnpj(value: str) -> bool:
    """Aceita também o CNPJ com letras, emitido desde julho de 2026."""
    if not re.fullmatch(r"[0-9A-Z]{12}\d{2}", value) or len(set(value)) == 1:
        return False
    numbers = [ord(c) - 48 for c in value]
    return all(
        _digit(sum(n * w for n, w in zip(numbers, _CNPJ_WEIGHTS[13 - size :], strict=False)))
        == numbers[size]
        for size in (12, 13)
    )


def document(value: str) -> str:
    cleaned = re.sub(r"[.\-/\s]", "", value).upper()
    if not is_cpf(cleaned) and not is_cnpj(cleaned):
        raise ValueError("Informe um CPF ou CNPJ válido.")
    return cleaned


def phone(value: str) -> str:
    """Guarda em E.164. Sem o código do país, assume o Brasil."""
    digits = re.sub(r"[\s().\-]", "", value)
    if not digits.startswith("+"):
        digits = f"+55{digits}"
    valid = r"\+55[1-9]\d(9\d{8}|[2-5]\d{7})" if digits.startswith("+55") else r"\+[1-9]\d{7,14}"
    if not re.fullmatch(valid, digits):
        raise ValueError("Informe o telefone com DDD, como (11) 98765-4321.")
    return digits


def phone_label(value: str) -> str:
    """Formato de leitura de um telefone em E.164: (11) 98765-4321."""
    if found := re.fullmatch(r"\+55(\d{2})(\d{4,5})(\d{4})", value):
        area, first, last = found.groups()
        return f"({area}) {first}-{last}"
    return value


def whatsapp_url(value: str, message: str) -> str:
    return f"https://wa.me/{value.removeprefix('+')}?text={quote(message)}"


def https_url(value: str) -> str:
    parts = urlsplit(value)
    if (
        parts.scheme != "https"
        or not parts.hostname
        or "." not in parts.hostname
        or parts.username is not None
        or any(c.isspace() for c in value)
    ):
        raise ValueError("Informe um endereço completo, começando com https://.")
    return value


SOCIAL_HOSTS = {
    "instagram": ("instagram.com",),
    "facebook": ("facebook.com", "fb.com"),
    "tiktok": ("tiktok.com",),
    "youtube": ("youtube.com", "youtu.be"),
    "x": ("x.com", "twitter.com"),
}


def social_url(network: str, value: str) -> str:
    host = urlsplit(https_url(value)).hostname or ""
    if not any(host == h or host.endswith(f".{h}") for h in SOCIAL_HOSTS[network]):
        raise ValueError(f"Informe um endereço de {SOCIAL_HOSTS[network][0]}.")
    return value


# Cores ------------------------------------------------------------------------------------

# Preto puro: é o que garante contraste de 4,5 em qualquer cor de fundo.
DARK_TEXT, LIGHT_TEXT = "#000000", "#ffffff"


def _luminance(color: str) -> float:
    channels = [int(color[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    red, green, blue = [
        c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels
    ]
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue


def contrast(first: str, second: str) -> float:
    high, low = sorted((_luminance(first), _luminance(second)), reverse=True)
    return (high + 0.05) / (low + 0.05)


def text_on(color: str) -> str:
    """Cor de texto mais legível sobre a cor escolhida pela arena."""
    return max((LIGHT_TEXT, DARK_TEXT), key=lambda option: contrast(color, option))


def color_warnings(primary: str, secondary: str) -> list[str]:
    warnings = []
    if contrast(primary, "#ffffff") < 3:
        warnings.append(
            "A cor principal é clara e some no fundo branco. Prefira um tom mais escuro."
        )
    if contrast(primary, secondary) < 1.5:
        warnings.append(
            "As duas cores são muito parecidas, então a secundária não vai se destacar."
        )
    return warnings
