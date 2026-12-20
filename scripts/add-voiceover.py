#!/usr/bin/env python3
"""Fits a screen recording to a voiceover read from the 10-paragraph script.

  scripts/add-voiceover.py demo/raw-XXXXXX.mov voice.mp3 [demo/cues.tsv] [out.mp4] [--no-contact-card]

Splits the voice at its pauses, then speeds up or holds each part of the recording so it lasts as long as the
paragraph spoken over it. cues.tsv is written by record-demo.sh. Three optional rows trim a take: "start" (where the
opening begins), "cut" (where the first wait ends) and "pick" (where the first answer is readable).
"""
import re
import subprocess
import sys
import tempfile
from pathlib import Path

GAP = 0.45  # silence kept between paragraphs
DELIVERY = 3  # seconds for a finished reply to show up in Messages
PARTS = 10


def run(*args):
    done = subprocess.run(args, capture_output=True, text=True)
    if done.returncode:
        sys.exit(f"{args[0]} failed:\n{done.stderr[-2000:]}")
    return done.stdout + done.stderr


def duration(path):
    return float(run("ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)))


def paragraphs(voice):
    log = run("ffmpeg", "-hide_banner", "-i", str(voice), "-af", "silencedetect=noise=-38dB:d=1.4", "-f", "null", "-")
    total, spoken, at = duration(voice), [], 0.0
    for start, end in zip(re.findall(r"silence_start: (-?[\d.]+)", log), re.findall(r"silence_end: ([\d.]+)", log)):
        if float(start) - at > 1:
            spoken.append((at, float(start)))
        at = float(end)
    if total - at > 1:
        spoken.append((at, total))
    if len(spoken) != PARTS:
        sys.exit(f"Expected {PARTS} paragraphs, found {len(spoken)}: {spoken}")
    return [(max(0, a - 0.12), min(total, b + 0.15)) for a, b in spoken]


def scenes(cues, end, card):
    """Which stretch of the recording plays under each group of paragraphs."""
    rows = [line.split("\t") for line in Path(cues).read_text().splitlines() if line]
    rows = [r for r in rows if not re.fullmatch(r"K-[A-Z0-9]{4,10}", r[2])]
    sent = [float(r[0]) for r in rows if r[1] == "sent"]
    replied = [float(r[0]) for r in rows if r[1] == "replied"]
    texts = 5 if card else 4
    if len(sent) != texts or len(replied) != texts:
        sys.exit(f"Expected {texts} texts and replies in {cues}, found {len(sent)} and {len(replied)}")
    marks = {r[1]: float(r[0]) for r in rows}
    shown = min(replied[0] + DELIVERY, sent[1])
    opening, cut, pick = marks.get("start", 0), marks.get("cut", shown), marks.get("pick", shown)
    done = min(replied[-1] + DELIVERY + 2, end)
    contact = [([4], sent[2], sent[3])] if card else []
    return [
        ([0], opening, sent[0]),  # opening, welcome
        ([1], sent[0], cut),  # who should I talk to
        ([2], pick, sent[1]),  # reading the pick
        ([3], sent[1], sent[2]),  # email
        *contact,
        ([5, 6, 7], sent[-2], sent[-1]),  # draft, then how it is built
        ([8, 9], sent[-1], done),  # receipt, close
    ]


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    card = "--no-contact-card" not in sys.argv
    if len(args) < 2:
        sys.exit(__doc__)
    video, voice = args[:2]
    cues = args[2] if len(args) > 2 else "demo/cues.tsv"
    out = args[3] if len(args) > 3 else "demo/linkedout-final.mp4"
    spoken, plan = paragraphs(voice), scenes(cues, duration(video), card)
    tmp = Path(tempfile.mkdtemp())

    graph, labels = [], []
    used = [p for parts, _, _ in plan for p in parts]
    for i in used:
        a, b = spoken[i]
        graph.append(f"[0:a]atrim={a}:{b},asetpts=PTS-STARTPTS,afade=t=in:d=0.03,areverse,afade=t=in:d=0.05,areverse,apad=pad_dur={GAP}[a{i}]")
        labels.append(f"[a{i}]")
    graph.append("".join(labels) + f"concat=n={len(used)}:v=0:a=1,highpass=f=80,afftdn=nr=8:nf=-45,acompressor=threshold=-24dB:ratio=2.5:attack=8:release=150,loudnorm=I=-16:TP=-1.5:LRA=9,aresample=48000[out]")
    run("ffmpeg", "-y", "-i", voice, "-filter_complex", ";".join(graph), "-map", "[out]", "-ac", "1", str(tmp / "voice.wav"))

    width = min(1920, int(run("ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "stream=width", "-of", "csv=p=0", video).strip()) // 2 * 2)
    graph, labels = [], []
    for i, (parts, a, b) in enumerate(plan):
        need = sum(spoken[p][1] - spoken[p][0] + GAP for p in parts)
        have = max(b - a, 0.1)
        speed = max(1.0, have / need)  # never slow down; hold the last frame instead
        hold = max(0.0, need - have / speed)
        print(f"paragraph {'+'.join(str(p + 1) for p in parts):>6}: {have:5.1f}s of screen -> {need:5.1f}s  ({speed:.1f}x, hold {hold:.1f}s)")
        graph.append(
            f"[0:v]trim={a}:{b},setpts=(PTS-STARTPTS)/{speed},fps=30,tpad=stop_mode=clone:stop_duration={hold + 1},"
            f"trim=duration={need},setpts=PTS-STARTPTS,scale={width}:-2,setsar=1[v{i}]"
        )
        labels.append(f"[v{i}]")
    graph.append("".join(labels) + f"concat=n={len(plan)}:v=1:a=0[out]")
    run("ffmpeg", "-y", "-i", video, "-i", str(tmp / "voice.wav"), "-filter_complex", ";".join(graph), "-map", "[out]", "-map", "1:a",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", out)
    length = duration(out)
    print(f"{out}: {length:.1f}s" + ("  TOO LONG for X (140s)" if length > 140 else ""))


main()
