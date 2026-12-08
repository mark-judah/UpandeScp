"""Index the links that tie field units to their parents.

Every Triad, Orchard Tree and Zone points at its Hexa / Row / Bed (``row`` / ``bed``) and carries
its block or greenhouse (``block`` / ``greenhouse``); every Bed (Hexa, Row, Bed) points at its block
or greenhouse (``Bed.greenhouse``). None of those columns was indexed, so each "this block's
units" read (the field map's per-farm counts, the Production Unit "Field units" card, the Hexa
regenerate) scanned the whole table: ~400k Triads on Mutara, ~260k on Kaitet. A Production Unit
is found from its block warehouse by ``Production Unit.warehouse``, also unindexed.

Like add_scouting_lookup_indexes this patch fails loudly when a core table is missing and checks
its own work before it is logged. The Production Unit index is only added where upande_production
is installed.
"""

import frappe

# (table, index name, columns)
_CORE = (
	("tabTriad", "triad_block_idx", ("block",)),
	("tabTriad", "triad_row_idx", ("row",)),
	("tabBed", "bed_greenhouse_type_idx", ("greenhouse", "unit_type")),
	("tabOrchard Tree", "tree_block_idx", ("block",)),
	("tabOrchard Tree", "tree_row_idx", ("row",)),
	("tabZone", "zone_greenhouse_idx", ("greenhouse",)),
	("tabZone", "zone_bed_idx", ("bed",)),
)
_OPTIONAL = (("tabProduction Unit", "production_unit_warehouse_idx", ("warehouse",)),)


def _table_exists(table):
	return bool(frappe.db.sql(
		"SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = %s",
		(table,),
	))


def _has_index_on(table, columns):
	"""Any index whose leading columns are ``columns`` (Frappe's own search_index counts)."""
	rows = frappe.db.sql(
		"SELECT INDEX_NAME, SEQ_IN_INDEX, COLUMN_NAME FROM information_schema.STATISTICS"
		" WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = %s ORDER BY INDEX_NAME, SEQ_IN_INDEX",
		(table,),
	)
	by_index = {}
	for name, _seq, col in rows:
		by_index.setdefault(name, []).append(col)
	return any(cols[: len(columns)] == list(columns) for cols in by_index.values())


def _add(table, name, columns):
	if _has_index_on(table, columns):
		return
	cols = ", ".join(f"`{c}`" for c in columns)
	frappe.db.sql_ddl(f"CREATE INDEX IF NOT EXISTS `{name}` ON `{table}` ({cols})")


def execute():
	missing = [t for t in {t for t, _n, _c in _CORE} if not _table_exists(t)]
	if missing:
		frappe.throw(
			"add_field_unit_parent_indexes: core tables missing: " + ", ".join(sorted(missing))
			+ ". Install upande_core's field unit doctypes and migrate again."
		)
	todo = list(_CORE) + [i for i in _OPTIONAL if _table_exists(i[0])]
	for table, name, columns in todo:
		_add(table, name, columns)
	absent = [f"{t}({', '.join(c)})" for t, _n, c in todo if not _has_index_on(t, c)]
	if absent:
		frappe.throw("add_field_unit_parent_indexes: indexes not created: " + "; ".join(absent))
