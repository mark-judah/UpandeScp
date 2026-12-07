"""A crop now belongs to one crop group only. Report (never change) any crop that
is already in more than one enabled group, so a manager can choose its group."""

from upande_scp.serverscripts.common import crop_groups


def execute():
	crop_groups.check_duplicate_crops(verbose=True)
