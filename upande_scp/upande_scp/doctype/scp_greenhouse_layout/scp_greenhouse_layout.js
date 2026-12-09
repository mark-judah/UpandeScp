// Preview and Generate: both go through geo.greenhouse_layout_api.
frappe.ui.form.on("SCP Greenhouse Layout", {
	refresh(frm) {
		if (frm.is_new()) return;
		const api = "upande_scp.serverscripts.geo.greenhouse_layout_api";
		frm.add_custom_button(__("Preview"), () =>
			frappe.call({ method: `${api}.preview_layout`, args: { greenhouse: frm.doc.name } }).then((r) => {
				const s = r.message || {};
				frappe.msgprint({
					title: __("Layout preview"),
					indicator: "blue",
					message: `${s.bed_sides} bed sides, ${s.zones} zones. Greenhouse ${s.length} m x ${s.width} m;
						beds use ${s.used} m along the path, ${s.spare} m spare at the far end.<br>
						First: ${(s.first || []).join(", ")}<br>Last: ${(s.last || []).join(", ")}`,
				});
			}),
		);
		frm.add_custom_button(__("Generate beds and zones"), () =>
			frappe.confirm(
				__("Write this greenhouse's beds and zones from the layout? Existing beds are updated in place."),
				() =>
					frappe
						.call({ method: `${api}.generate_layout`, args: { greenhouse: frm.doc.name }, freeze: true })
						.then(() => frm.reload_doc()),
			),
		);
	},
});
