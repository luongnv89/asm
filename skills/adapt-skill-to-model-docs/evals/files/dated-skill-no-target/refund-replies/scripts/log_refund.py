import argparse
p=argparse.ArgumentParser();p.add_argument("--ticket");p.add_argument("--amount");p.add_argument("--dry-run",action="store_true")
a=p.parse_args();print(("DRY RUN " if a.dry_run else "")+f"{a.ticket} {a.amount}")
