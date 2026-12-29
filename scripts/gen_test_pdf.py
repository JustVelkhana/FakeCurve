"""
Generate deterministic self-contained 4-page synthetic vector+raster test PDF
for CI and end-to-end FakeCurve testing (no third-party copyrighted papers).
"""
import io
import os
import random
import hashlib
import struct
import numpy as np
import pymupdf
from PIL import Image


def honest_noise(tag: str, n: int) -> np.ndarray:
    """Cryptographic hash noise (not from MT19937/PCG64/pyrandom)."""
    vals = []
    for i in range(n):
        h = hashlib.sha256(f"{tag}:{i}".encode()).digest()
        u1 = (struct.unpack("<Q", h[:8])[0] + 0.5) / (1 << 64)
        u2 = (struct.unpack("<Q", h[8:16])[0] + 0.5) / (1 << 64)
        z = np.sqrt(-2.0 * np.log(u1)) * np.cos(2.0 * np.pi * u2)
        vals.append(z)
    return np.array(vals, dtype=np.float64)


def simplify_collinear(xs: np.ndarray, ys: np.ndarray, drop_every: int = 23):
    """Simulate Matplotlib path.simplify dropping ~8 collinear intermediate points."""
    keep = [0]
    for i in range(1, len(xs) - 1):
        if i % drop_every == 0:
            # make point collinear with neighbors if dropped? We just omit it like Matplotlib simplify
            continue
        keep.append(i)
    keep.append(len(xs) - 1)
    idx = np.array(keep)
    return xs[idx], ys[idx]


def build_subplot_xobj(doc: pymupdf.Document, y_vals: np.ndarray, color_rgb=(0.945, 0.424, 0.137),
                       with_text_ticks: bool = False, title: str = "", simplify: bool = True) -> int:
    """Create a Form XObject containing a 200x140 plot box (spine + orange vector curve)."""
    # Inner subplot in local coords [0, 240] x [0, 180]
    # Plot box inside: x in [30, 210] (w=180), y in [25, 145] (h=120, PDF bottom-up)
    x0, x1 = 30.0, 210.0
    y0, y1 = 25.0, 145.0
    n = len(y_vals)
    xs = np.linspace(x0, x1, n)
    ys = y0 + y_vals * (y1 - y0)
    if simplify and n >= 50:
        xs, ys = simplify_collinear(xs, ys, drop_every=25)

    cmds = []
    # Black axis spine rectangle (drawn as 4 crisp lines like matplotlib/PPT)
    cmds.append("0 0 0 RG 0.8 w")
    cmds.append(f"{x0:.4f} {y0:.4f} m {x1:.4f} {y0:.4f} l S")
    cmds.append(f"{x0:.4f} {y1:.4f} m {x1:.4f} {y1:.4f} l S")
    cmds.append(f"{x0:.4f} {y0:.4f} m {x0:.4f} {y1:.4f} l S")
    cmds.append(f"{x1:.4f} {y0:.4f} m {x1:.4f} {y1:.4f} l S")

    # Curve polyline
    r, g, b = color_rgb
    cmds.append(f"{r:.4f} {g:.4f} {b:.4f} RG 1.1 w")
    cmds.append(f"{xs[0]:.5f} {ys[0]:.5f} m")
    for xv, yv in zip(xs[1:], ys[1:]):
        cmds.append(f"{xv:.5f} {yv:.5f} l")
    cmds.append("S")

    if with_text_ticks:
        # Add numeric y-ticks 0.0..1.0 and x-ticks 0..200
        cmds.append("0 0 0 rg")
        for tick_v in [0.0, 0.2, 0.4, 0.6, 0.8, 1.0]:
            ty = y0 + tick_v * (y1 - y0) - 2.5
            cmds.append(f"BT /F1 7 Tf {x0 - 16:.2f} {ty:.2f} Td ({tick_v:.1f}) Tj ET")
        for tick_x in [0, 40, 80, 120, 160, 200]:
            tx = x0 + (tick_x / 200.0) * (x1 - x0) - 4.0
            cmds.append(f"BT /F1 7 Tf {tx:.2f} {y0 - 10:.2f} Td ({tick_x}) Tj ET")
    if title:
        cmds.append(f"0 0 0 rg BT /F1 8 Tf {x0 + 40:.2f} {y1 + 6:.2f} Td ({title}) Tj ET")

    stream_bytes = ("\n".join(cmds) + "\n").encode("ascii")

    # Create Font + Inner Form XObject + Outer nested Form XObject (testing 2-level Form XObject + CTM!)
    font_xref = doc.get_new_xref()
    doc.update_object(font_xref, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")

    inner_xref = doc.get_new_xref()
    doc.update_object(
        inner_xref,
        f"<< /Type /XObject /Subtype /Form /FormType 1 /BBox [0 0 240 180] "
        f"/Resources << /Font << /F1 {font_xref} 0 R >> >> >>"
    )
    doc.update_stream(inner_xref, stream_bytes)

    # Outer Form XObject scales inner by 0.5 and translates by (10, 5) to exercise nested CTM math
    outer_xref = doc.get_new_xref()
    doc.update_object(
        outer_xref,
        f"<< /Type /XObject /Subtype /Form /FormType 1 /BBox [0 0 140 100] "
        f"/Resources << /XObject << /Inner {inner_xref} 0 R >> >> >>"
    )
    doc.update_stream(outer_xref, b"q 0.5 0 0 0.5 10 5 cm /Inner Do Q\n")
    return outer_xref


def place_xobjs_grid(doc: pymupdf.Document, page: pymupdf.Page, xrefs: list[int]):
    """Place up to 6 Form XObjects on a 612x792 page in a 2x3 grid."""
    positions = [
        (60, 520), (235, 520), (410, 520),
        (60, 340), (235, 340), (410, 340),
    ]
    res_entries = []
    draw_cmds = []
    for idx, (xref, (px, py)) in enumerate(zip(xrefs, positions)):
        name = f"Sub{idx}"
        res_entries.append(f"/{name} {xref} 0 R")
        draw_cmds.append(f"q 1.15 0 0 1.15 {px} {py} cm /{name} Do Q")

    # Attach XObject resources to page and update content stream
    page_obj = doc.xref_object(page.xref)
    res_xref = doc.get_new_xref()
    doc.update_object(res_xref, f"<< /XObject << {' '.join(res_entries)} >> >>")
    content_xref = doc.get_new_xref()
    doc.update_object(content_xref, "<<>>")
    doc.update_stream(content_xref, ("\n".join(draw_cmds) + "\n").encode("ascii"))
    doc.xref_set_key(page.xref, "Resources", f"{res_xref} 0 R")
    doc.xref_set_key(page.xref, "Contents", f"{content_xref} 0 R")
    _ = page_obj


def main():
    doc = pymupdf.open()
    t200 = np.arange(200, dtype=np.float64)

    # SAGA-style 6 curves (5 unique seeds + 1 vertical shift of -0.00634)
    specs = [
        (43,  0.04,          0.52, 30.0, 0.001, 0.0030),
        (47,  0.06,          0.53, 38.0, 0.001, 0.0022),
        (47,  0.06 - 0.00634,0.53, 38.0, 0.001, 0.0022),
        (51,  0.10,          0.58, 38.0, 0.015, 0.0020),
        (102, 0.09,          0.57, 37.0, 0.015, 0.0035),
        (553, 0.07,          0.53, 45.0, 0.013, 0.0030),
    ]
    p1_curves = []
    for seed, c, a, tau, d, sig in specs:
        z = np.random.RandomState(seed).randn(200)
        y = c + a * np.exp(-t200 / tau) + d * np.exp(-t200 / 50.0) * np.sin(0.3 * t200) + sig * z
        p1_curves.append(y)

    # Page 1: nested Form XObjects, outlined-style (no text ticks)
    p1 = doc.new_page(width=612, height=792)
    xobjs_p1 = [build_subplot_xobj(doc, y, with_text_ticks=False) for y in p1_curves]
    place_xobjs_grid(doc, p1, xobjs_p1)

    # Page 2: shuffled 1-to-1 copies of Page 1 curves + text axis ticks
    p2 = doc.new_page(width=612, height=792)
    perm = [3, 2, 1, 0, 4, 5]
    xobjs_p2 = [build_subplot_xobj(doc, p1_curves[i], with_text_ticks=True) for i in perm]
    place_xobjs_grid(doc, p2, xobjs_p2)

    # Page 3: PCG64(7) logistic, MT19937(42) offset=100, pyrandom(42) linear + 3 honest controls
    p3 = doc.new_page(width=612, height=792)
    t100 = np.arange(100, dtype=np.float64)
    y_pcg = 0.15 + 0.70 / (1.0 + np.exp(-(t100 - 40.0) / 10.0)) + 0.015 * np.random.default_rng(7).standard_normal(100)
    z_mt42 = np.random.RandomState(42).randn(200)[100:200]
    y_mt_off = 0.80 - 0.60 * (1.0 - np.exp(-t100 / 25.0)) + 0.012 * z_mt42
    r_py = random.Random(42)
    z_py = np.array([r_py.gauss(0.0, 1.0) for _ in range(100)])
    y_py_lin = 0.20 + 0.005 * t100 + 0.018 * z_py

    # 3 honest non-seeded smooth curves (N=30, 100, 200)
    t30 = np.arange(30, dtype=np.float64)
    y_hon1 = 0.10 + 0.65 * np.exp(-t30 / 8.0) + 0.015 * honest_noise("honest_a", 30)
    y_hon2 = 0.12 + 0.60 * np.exp(-t100 / 28.0) + 0.012 * honest_noise("honest_b", 100)
    y_hon3 = 0.08 + 0.55 * np.exp(-t200 / 40.0) + 0.008 * honest_noise("honest_c", 200)

    p3_list = [
        (y_pcg, (0.12, 0.47, 0.71)),
        (y_mt_off, (0.17, 0.63, 0.17)),
        (y_py_lin, (0.84, 0.15, 0.16)),
        (y_hon1, (0.58, 0.40, 0.74)),
        (y_hon2, (0.55, 0.34, 0.29)),
        (y_hon3, (0.09, 0.75, 0.81)),
    ]
    xobjs_p3 = [build_subplot_xobj(doc, y, color_rgb=col, with_text_ticks=True, simplify=False) for y, col in p3_list]
    place_xobjs_grid(doc, p3, xobjs_p3)

    # Page 4: Embedded raster PNG only (zero vector curves)
    p4 = doc.new_page(width=612, height=792)
    img = Image.new("RGB", (400, 300), color=(240, 245, 250))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    p4.insert_image(pymupdf.Rect(100, 250, 500, 550), stream=buf.getvalue())

    os.makedirs("tests/fixtures", exist_ok=True)
    out_path = "tests/fixtures/synthetic_paper.pdf"
    doc.save(out_path)
    doc.close()
    print(f"Generated {out_path} (4 pages) successfully.")


if __name__ == "__main__":
    main()
