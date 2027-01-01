# Diegetic combat HUD mockup (rough)

This is a rough first pass at the diegetic combat screen for James to review. It is not final.

- `combat_diegetic_1080.png`: the 1920x1080 master.
- `combat_diegetic_540.png`: the same logical layout at 960x540.
- `pieces/`: the painted pieces made with `art.generate` (OpenAI gpt-6.3-astra). All except `tray_attack_altar.png` use the `dark_pulp_parts` preset. The altar was painted earlier with a separate `dark_pulp_ui` preset, which has since been deleted. Its re-render with `dark_pulp_parts` did not finish, so the earlier altar stands in.
- `../fonts/`: Bebas Neue (display, headings and numbers) and Barlow Medium and SemiBold (small text). Both are under the SIL Open Font License 1.1, and the licence files are next to them. Bebas Neue digits are all the same width by default, and Barlow has tabular numerals through `tnum`.

All numbers are placeholders: host HP 8/12, level 2, XP 4/15, steel 31/40, heat 4, 4 dice, damage 15, parry 2, thrall 10/36, intent 6.

The host and the enemy come from `rig.preview` rest and hurt frames of the warrior and the dark knight. The dark knight stands in for the Barrow Thrall. Blade cracks, notches, heat glow, wounds, rune glow and the alignment tint are painted in code for the mockup only.
