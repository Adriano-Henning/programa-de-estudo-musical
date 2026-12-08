"""Testes da validação de links e da separação de título/artista.
Rode a partir de backend/:  python -m tests.test_youtube"""
from app import youtube


def run():
    for url in ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10", "youtu.be/dQw4w9WgXcQ?si=abc",
                "https://music.youtube.com/watch?v=dQw4w9WgXcQ", "https://www.youtube.com/shorts/dQw4w9WgXcQ",
                "https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1"]:
        assert youtube.video_id(url) == "dQw4w9WgXcQ", url
    for url in ["", "https://vimeo.com/1", "https://www.youtube.com/playlist?list=PL1", "https://youtube.com/watch?v=abc"]:
        try:
            youtube.video_id(url)
            raise AssertionError(f"deveria rejeitar {url!r}")
        except ValueError:
            pass
    assert youtube.split_title("Metallica - Nothing Else Matters (Official Music Video)", "Metallica") == ("Nothing Else Matters", "Metallica")
    assert youtube.split_title("Garota de Ipanema [Áudio Oficial]", "Tom Jobim - Topic") == ("Garota de Ipanema", "Tom Jobim")
    assert youtube.split_title("Legião Urbana — Tempo Perdido | Ao Vivo", "LegiaoUrbanaVEVO") == ("Tempo Perdido", "Legião Urbana")
    s = youtube.clean_source({"url": "https://youtu.be/dQw4w9WgXcQ", "channel": "X", "evil": "<script>"})
    assert s["video_id"] == "dQw4w9WgXcQ" and s["channel"] == "X" and "evil" not in s
    print("ok: testes do YouTube passaram")


if __name__ == "__main__":
    run()
