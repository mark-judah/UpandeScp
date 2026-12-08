// production_unit.js — the "Field units" card on upande_production's Production Unit form.
//
// What SCP holds under this unit (Hexas / Rows / Beds, their Triads / Trees / Zones, last
// scouting), read live through the existing links (serverscripts/geo/field_units.py). Nothing is
// stored on the unit, so the 400,000-row triad tables are never copied.

frappe.ui.form.on("Production Unit", {
	refresh(frm) {
		if (frm.is_new()) return;
		frappe.call({
			method: "upande_scp.serverscripts.geo.field_units.get_field_units",
			args: { production_unit: frm.doc.name },
			callback: (r) => render_field_units(frm, r.message || {}),
		});
	},
});

function render_field_units(frm, data) {
	const t = data.totals || {};
	const blocks = data.blocks || [];
	if (!blocks.length) return;
	const n = (v) => frappe.format(v || 0, { fieldtype: "Int" });
	const list = (doctype, filters, label) =>
		`<a href="#" class="scp-fu-link" data-doctype="${doctype}" data-filters='${JSON.stringify(filters).replace(/'/g, "&#39;")}'>${label}</a>`;
	const one = blocks.length === 1 ? blocks[0].warehouse : null;
	const where = (field) => (one ? { [field]: one } : { [field]: ["in", blocks.map((b) => b.warehouse)] });

	const parts = [];
	if (t.hexas) parts.push(list("Bed", { ...where("greenhouse"), unit_type: "Hexa" }, `${n(t.hexas)} Hexas`));
	if (t.triads) parts.push(list("Triad", where("block"), `${n(t.triads)} Triads`));
	if (t.rows) parts.push(list("Bed", { ...where("greenhouse"), unit_type: "Row" }, `${n(t.rows)} Rows`));
	if (t.trees) parts.push(list("Orchard Tree", where("block"), `${n(t.trees)} Trees`));
	if (t.beds) parts.push(list("Bed", { ...where("greenhouse"), unit_type: "Bed" }, `${n(t.beds)} Beds`));
	if (t.zones) parts.push(list("Zone", where("greenhouse"), `${n(t.zones)} Zones`));
	if (!parts.length) parts.push(__("No field units yet"));

	const scouted = t.last_scouted
		? `${__("Last scouted")} ${frappe.datetime.str_to_user(t.last_scouted)} · ` +
		  list("Scouting Entry", where("block"), `${n(t.entries)} ${__("entries")}`)
		: __("Not scouted yet");
	const map = data.crop
		? ` · <a href="/scp_app#/${encodeURIComponent(data.crop.trim().toLowerCase().replace(/\s+/g, "-"))}/scouting-map">${__("Open scouting map")}</a>`
		: "";
	const outline = t.without_outline
		? `<div class="text-muted small">${__("{0} block(s) have no outline in SCP or Production", [t.without_outline])}</div>`
		: "";
	const many = blocks.length > 1 ? ` (${__("{0} blocks", [n(t.blocks)])})` : "";

	frm.dashboard.add_section(
		`<div class="scp-field-units">
			<div><b>${__("SCP field units")}</b>${many}: ${parts.join(" · ")}</div>
			<div class="text-muted">${scouted}${map}</div>
			${outline}
		</div>`,
		__("Field units"),
	);
	frm.dashboard.wrapper.find(".scp-field-units .scp-fu-link").on("click", function (e) {
		e.preventDefault();
		frappe.route_options = JSON.parse(this.dataset.filters);
		frappe.set_route("List", this.dataset.doctype);
	});
}
