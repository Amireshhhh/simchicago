"""City Terminal data build (server side): boards, map layers, crosswalks and the findings feed for Chicago,
New York City and Los Angeles, computed from the portals (through soda.py) and the repository's pinned files.

python -m simchi.terminal build --out DIR [--offline]

Every panel carries a receipt (receipts.py) and one of the five badges; nothing is typed in. Design:
docs/TERMINAL_DESIGN.md.
"""
