import html
import re
import bleach

ALLOWED_TAGS = [
    "p",
    "br",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "s",
    "h1",
    "h2",
    "h3",
    "h4",
    "ul",
    "ol",
    "li",
    "blockquote",
    "pre",
    "code",
    "a",
    "hr",
    "div",
    "span",
    "font",
]

ALLOWED_ATTRIBUTES = {
    "a": ["href", "title", "target", "rel"],
    "code": ["class"],
    "pre": ["class"],
    "span": ["class"],
    "div": ["class"],
    "p": ["class"],
    "font": ["size", "face"],
}

ALLOWED_PROTOCOLS = ["http", "https", "mailto"]


def sanitize_email_html(raw_html: str) -> str:
    cleaned = bleach.clean(
        raw_html,
        tags=ALLOWED_TAGS,
        attributes=ALLOWED_ATTRIBUTES,
        protocols=ALLOWED_PROTOCOLS,
        strip=True,
    )
    return cleaned.strip()


def html_to_plain_text(clean_html: str) -> str:
    text = re.sub(r"</(p|div|li|h[1-6]|br|tr|blockquote|pre)>", " ", clean_html, flags=re.IGNORECASE)
    text = re.sub(r"<br\s*/?>", " ", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", "", text)
    text = html.unescape(text)
    return " ".join(text.split())


def make_snippet(plain_text: str, max_len: int = 120) -> str:
    if len(plain_text) <= max_len:
        return plain_text
    return plain_text[: max_len - 1].rstrip() + "…"
