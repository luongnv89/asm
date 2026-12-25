import csv,sys
from decimal import Decimal as D,ROUND_HALF_UP
print(sum((D(r["qty"])*D(r["unit_price"])).quantize(D("0.01"),ROUND_HALF_UP) for r in csv.DictReader(open(sys.argv[1]))))
