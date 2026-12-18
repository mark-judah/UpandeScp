"""The arithmetic of a greenhouse risk profile, with no database in it.

Taken from the farm's FCM risk-profiling sheet ("GH Risk Profiling", 2026):

* Each parameter has a criteria cell such as ``0 = 0, 1>= = 7``: nothing found
  scores 0, anything found scores the parameter's **weight** (7 for a door, 5 for
  the roof, 1 for a trap catch...). Here that is ``weight`` and ``threshold``:
  a parameter scores its weight once its observed value reaches the threshold.
* A greenhouse's **Total Risk Score** is the plain sum of its parameter points
  (the sheet's ``=SUM(D5:D18)``). The sheet's note says "Weighted Sum (Max 10)"
  but its bands (0-3 Low, 4-6 Medium, >=7 High) are applied to that raw sum,
  whose real maximum is the sum of all the weights (64 on the sheet). The
  profile's ``band_basis`` chooses: ``Points`` (the sheet as it stands, default)
  or ``Scaled to 10`` (total / max points x 10, so the note's "max 10" holds).
* The sheet's **Farm Score** column averages each parameter over the greenhouses
  that have a value (``=AVERAGE(D5:W5)``) and sums those averages. A parameter
  nobody has assessed is left out (the sheet's blank location row would be a
  #DIV/0! there).

A value of ``None`` means "not assessed": it scores nothing and is left out of
the farm averages, which is different from a 0 ("assessed, nothing found").
"""
from __future__ import annotations

LOW, MEDIUM, HIGH = "Low", "Medium", "High"
BANDS = (LOW, MEDIUM, HIGH)
BASIS_POINTS = "Points"
BASIS_SCALED = "Scaled to 10"


def points(value, weight, threshold=1.0):
    """What a parameter scores: ``weight`` when ``value`` reaches ``threshold``, else 0.

    ``None`` (not assessed) scores 0. A threshold of 0 or less means "any value above 0".
    """
    if value is None:
        return 0.0
    v = float(value)
    t = float(threshold or 0)
    hit = v >= t if t > 0 else v > 0
    return float(weight or 0) if hit else 0.0


def total(point_list) -> float:
    """The Total Risk Score: the sum of the parameter points."""
    return round(sum(float(p or 0) for p in point_list), 4)


def scaled(total_points, max_points) -> float:
    """The total on a 0-10 scale (so a house that trips everything is 10)."""
    if not max_points:
        return 0.0
    return round(float(total_points) / float(max_points) * 10, 1)


def band(score, low_max=3, medium_max=6) -> str:
    """Low up to ``low_max``, Medium up to ``medium_max``, High above.

    The sheet's integer bands "0-3 / 4 to 6 / >=7" are ``low_max=3, medium_max=6``;
    a fractional score such as 3.5 falls in the band it has not left yet (Low).
    """
    s = float(score or 0)
    if s < float(low_max) + 1:
        return LOW
    if s < float(medium_max) + 1:
        return MEDIUM
    return HIGH


def band_of_total(total_points, max_points, basis=BASIS_POINTS, low_max=3, medium_max=6) -> str:
    score = scaled(total_points, max_points) if basis == BASIS_SCALED else total_points
    return band(score, low_max, medium_max)


def farm_average(values):
    """The sheet's AVERAGE: mean of the assessed values, None when there are none."""
    got = [float(v) for v in values if v is not None]
    return round(sum(got) / len(got), 4) if got else None


def farm_score(per_parameter_points):
    """The sheet's Farm Score: the sum of each parameter's average over the greenhouses.

    ``per_parameter_points`` is one list of per-greenhouse points per parameter
    (``None`` for a greenhouse that was not assessed on it).
    """
    return round(sum(farm_average(col) or 0 for col in per_parameter_points), 4)
