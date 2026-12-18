"""Seed the Rose FCM risk profile (the farm's GH Risk Profiling sheet). Idempotent."""
from upande_scp.serverscripts.risk.seed import seed_profile


def execute():
    seed_profile("Rose")
