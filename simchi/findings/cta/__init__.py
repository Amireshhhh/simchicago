"""Exploratory CTA findings computed from the SimChicago polling archive (release assets history-<YYYY>).

QUARANTINED. Everything this package computes carries the badge "Exploratory" and is shown only in the
terminal's Lab, under the "not validated" banner. The archive dates it reads (2026-11-13 onward) are the
same dates the pre-registered tests W2, W3 and W10 will use, so nothing here is a confirmed result: it
stays in the Lab until it is recomputed by this code and passes a check committed before its data are read.

python -m simchi.findings.cta --archive DIR [--download] [--out FILE]

Modules: archive (locating, downloading and fingerprinting archive files), congestion (segment delay
against the evening reference, per bus), wait (excess wait time with the speed-heterogeneity
correction), geometry (segment polylines), crashes (serious crashes and bus delay on the same streets,
deduplicated across directions and routes), trains (station headways), ridership, build (the CLI).
"""
