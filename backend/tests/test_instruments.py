"""Testes da identificação de instrumentos e da separação por trecho (sem pytest: python -m tests.test_instruments)."""
import numpy as np

from app.audio import instruments as I
from app.audio import separation as S


def test_classify_guitar():
    # Valores medidos em sinais sintéticos de calibração (ver instruments.classify_guitar).
    assert I.classify_guitar({"hf": 0.06, "air": 0.006, "flatness": 0.0011, "dynamics_db": 0.7})[0] == "distorted"
    assert I.classify_guitar({"hf": 0.007, "air": 0.0, "flatness": 0.0, "dynamics_db": 3.7})[0] == "clean"
    assert I.classify_guitar({"hf": 0.033, "air": 0.0002, "flatness": 0.0001, "dynamics_db": 5.8})[0] == "acoustic"
    kind, conf, _ = I.classify_guitar(None)  # pouco sinal: palpite com confiança baixa
    assert kind == "clean" and conf < 0.5


def test_presence():
    sr = I.SR
    t = np.arange(sr * 4) / sr
    loud = (0.3 * np.sin(2 * np.pi * 110 * t)).astype(np.float32)
    assert I.presence(loud, 0.25)["present"]
    assert not I.presence(loud * 0.001, 0.25)["present"]


def test_covers_and_merge():
    assert not S.covers(None, None, None, 60)
    assert S.covers({"stems": {}}, 10, 20, 60)                     # separação antiga = música inteira
    st = {"stems": {}, "covered": [[9.0, 31.0]]}
    assert S.covers(st, 10, 30, 60) and not S.covers(st, 25, 40, 60)
    assert S._merge([[30, 40], [0, 10], [9, 20]]) == [[0, 20], [30, 40]]


if __name__ == "__main__":
    test_classify_guitar()
    test_presence()
    test_covers_and_merge()
    print("ok: testes de instrumentos passaram")
