"""Generate the spike's test episodes: a spoken time marker every 10 s over a quiet tone.

The voice ("Episode two, one minute twenty") lets you check ±skip and resume
by ear, e.g. while driving. Each episode has its own tone pitch.
Requires: espeak-ng, ffmpeg, numpy.  Run: python3 spike/tools/gen_audio.py
"""
import subprocess, tempfile, wave, pathlib
import numpy as np

RATE = 22050
OUT = pathlib.Path(__file__).resolve().parent.parent / "audio"
EPISODES = [  # (number, duration in s, tone Hz)
    (1, 120, 220.0),
    (2, 180, 277.2),
    (3, 120, 329.6),
]
NUMBERS = "zero one two three four five six seven eight nine".split()


def say(text: str) -> np.ndarray:
    with tempfile.NamedTemporaryFile(suffix=".wav") as f:
        subprocess.run(["espeak-ng", "-s", "165", "-w", f.name, text], check=True)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", f.name,
                        "-ar", str(RATE), "-ac", "1", f.name + ".r.wav"], check=True)
        with wave.open(f.name + ".r.wav") as w:
            data = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
        pathlib.Path(f.name + ".r.wav").unlink()
    return data.astype(np.float32) / 32768


def label(t: int) -> str:
    m, s = divmod(t, 60)
    parts = []
    if m:
        parts.append("one minute" if m == 1 else f"{NUMBERS[m]} minutes")
    if s or not m:
        parts.append(f"{s} seconds" if s else "zero seconds")
    return " ".join(parts)


def build(num: int, duration: int, hz: float) -> None:
    n = duration * RATE
    t = np.arange(n) / RATE
    track = 0.04 * np.sin(2 * np.pi * hz * t).astype(np.float32)
    for mark in range(0, duration, 10):
        if mark == 0:
            text = f"Episode {NUMBERS[num]}. Start."
        elif mark >= duration - 10:
            text = f"Episode {NUMBERS[num]}. {label(mark)}. Ending soon."
        else:
            text = f"Episode {NUMBERS[num]}, {label(mark)}"
        v = say(text)
        i = mark * RATE
        track[i:i + len(v)] += v[: n - i] * 0.9
    pcm = (np.clip(track, -1, 1) * 32767).astype(np.int16)
    with tempfile.NamedTemporaryFile(suffix=".wav") as f:
        with wave.open(f.name, "wb") as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(RATE)
            w.writeframes(pcm.tobytes())
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", f.name,
                        "-codec:a", "libmp3lame", "-b:a", "48k",
                        "-metadata", f"title=podpod test episode {num}",
                        str(OUT / f"ep{num}.mp3")], check=True)


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    for ep in EPISODES:
        build(*ep)
        print("built", OUT / f"ep{ep[0]}.mp3")
