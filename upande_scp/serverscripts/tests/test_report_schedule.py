"""The report email dispatcher's pure "is it due" logic: no database."""
import unittest
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from upande_scp.serverscripts.reports import schedule as S

EAT = S.EAT


def cfg(**kw):
	base = S.REPORTS["spray_records"]["default"]
	return S.normalise({**base, **kw}, base)


def at(y, m, d, hh, mm=0):
	return datetime(y, m, d, hh, mm, tzinfo=EAT)


class TestDue(unittest.TestCase):
	def test_defaults_reproduce_the_old_crons(self):
		d = {k: S.normalise(v["default"], v["default"]) for k, v in S.REPORTS.items()}
		self.assertEqual((d["daily_scouting"]["frequency"], d["daily_scouting"]["time"]), ("Daily", "17:00"))
		self.assertEqual((d["weekly_trap"]["weekdays"], d["weekly_trap"]["time"]), (["Monday"], "08:00"))
		self.assertEqual((d["block_weekly"]["weekdays"], d["block_weekly"]["time"]), (["Monday"], "07:00"))
		self.assertEqual((d["spray_records"]["weekdays"], d["spray_records"]["time"]), (["Monday"], "07:30"))
		self.assertEqual((d["fcm_weekly"]["weekdays"], d["fcm_weekly"]["time"]), (["Tuesday"], "08:00"))

	def test_weekly_sends_on_its_day_at_its_time(self):
		c = cfg()  # Monday 07:30
		self.assertTrue(S.is_due(c, None, at(2026, 11, 16, 7, 30)))  # a Monday
		self.assertTrue(S.is_due(c, None, at(2026, 11, 16, 7, 45)))
		self.assertFalse(S.is_due(c, None, at(2026, 11, 16, 7, 15)))  # too early
		self.assertFalse(S.is_due(c, None, at(2026, 11, 17, 7, 30)))  # a Tuesday

	def test_a_missed_tick_still_sends_within_grace_but_not_hours_late(self):
		c = cfg()
		self.assertTrue(S.is_due(c, None, at(2026, 11, 16, 9, 25)))
		self.assertFalse(S.is_due(c, None, at(2026, 11, 16, 9, 30)))
		self.assertFalse(S.is_due(c, None, at(2026, 11, 16, 15, 0)))

	def test_already_sent_today_never_sends_again(self):
		c = cfg()
		self.assertFalse(S.is_due(c, at(2026, 11, 16, 7, 31), at(2026, 11, 16, 7, 45)))
		# moving the time later after a send must not send a second one
		c2 = cfg(time="09:00")
		self.assertFalse(S.is_due(c2, at(2026, 11, 16, 7, 31), at(2026, 11, 16, 9, 0)))
		# last week's send does not block this week's
		self.assertTrue(S.is_due(c, at(2026, 11, 9, 7, 31), at(2026, 11, 16, 7, 30)))

	def test_off_never_sends(self):
		self.assertFalse(S.is_due(cfg(enabled=0), None, at(2026, 11, 16, 7, 30)))

	def test_timezone_is_the_farm_clock(self):
		c = cfg(time="17:00", frequency="Daily")
		# 14:00 UTC is 17:00 in Nairobi; 17:00 UTC is 20:00 there, past grace
		self.assertTrue(S.is_due(c, None, datetime(2026, 11, 16, 14, 0, tzinfo=timezone.utc).astimezone(EAT)))
		self.assertFalse(S.is_due(c, None, datetime(2026, 11, 16, 17, 0, tzinfo=timezone.utc).astimezone(EAT)))
		# a send stamped in UTC late evening is "today" in Nairobi after midnight
		last = datetime(2026, 11, 15, 21, 30, tzinfo=timezone.utc)  # 00:30 on the 16th EAT
		self.assertFalse(S.is_due(c, last, at(2026, 11, 16, 17, 0)))

	def test_naive_last_sent_is_local(self):
		c = cfg(frequency="Daily", time="08:00")
		self.assertFalse(S.is_due(c, datetime(2026, 11, 16, 8, 0), at(2026, 11, 16, 8, 15)))

	def test_daily(self):
		c = cfg(frequency="Daily", time="17:00")
		for d in (16, 17, 21):
			self.assertTrue(S.is_due(c, None, at(2026, 11, d, 17, 0)))

	def test_every_n_days(self):
		c = cfg(frequency="Every N days", interval_days=3, time="08:00")
		last = at(2026, 11, 10, 8, 0)
		self.assertFalse(S.is_due(c, last, at(2026, 11, 12, 8, 0)))
		self.assertTrue(S.is_due(c, last, at(2026, 11, 13, 8, 0)))
		self.assertTrue(S.is_due(c, last, at(2026, 11, 14, 8, 0)))  # missed day still due
		self.assertTrue(S.is_due(c, None, at(2026, 11, 12, 8, 0)))  # never sent: first slot

	def test_monthly_and_month_end(self):
		c = cfg(frequency="Monthly", month_day=15, time="06:00")
		self.assertTrue(S.is_due(c, None, at(2026, 11, 15, 6, 0)))
		self.assertFalse(S.is_due(c, None, at(2026, 11, 14, 6, 0)))
		c31 = cfg(frequency="Monthly", month_day=31, time="06:00")
		self.assertTrue(S.is_due(c31, None, at(2026, 11, 30, 6, 0)))  # 30-day month
		self.assertFalse(S.is_due(c31, None, at(2026, 11, 29, 6, 0)))
		self.assertTrue(S.is_due(c31, None, at(2026, 2, 28, 6, 0)))  # February
		self.assertTrue(S.is_due(c31, None, at(2028, 2, 29, 6, 0)))  # leap year
		self.assertTrue(S.is_due(c31, None, at(2026, 12, 31, 6, 0)))

	def test_several_weekdays(self):
		c = cfg(weekdays=["Monday", "Thursday"], time="08:00")
		self.assertTrue(S.is_due(c, None, at(2026, 11, 19, 8, 0)))  # Thursday
		self.assertFalse(S.is_due(c, None, at(2026, 11, 18, 8, 0)))

	def test_next_send(self):
		c = cfg(time="07:30")  # Monday
		self.assertEqual(S.next_send(c, None, at(2026, 11, 16, 8, 0)), at(2026, 11, 23, 7, 30))
		self.assertEqual(S.next_send(c, None, at(2026, 11, 16, 7, 0)), at(2026, 11, 16, 7, 30))
		self.assertIsNone(S.next_send(cfg(enabled=0), None, at(2026, 11, 16, 7, 0)))


class TestNormalise(unittest.TestCase):
	def test_bad_values_fall_back(self):
		d = S.REPORTS["weekly_trap"]["default"]
		c = S.normalise({"frequency": "Hourly", "time": "25:99", "weekdays": ["Funday"], "interval_days": "x", "month_day": 99}, d)
		self.assertEqual((c["frequency"], c["time"], c["weekdays"]), ("Weekly", "08:00", ["Monday"]))
		self.assertEqual((c["interval_days"], c["month_day"]), (2, 31))

	def test_keeps_a_good_row(self):
		d = S.REPORTS["weekly_trap"]["default"]
		c = S.normalise({"enabled": 0, "frequency": "Monthly", "time": "6:05", "month_day": 3}, d)
		self.assertEqual((c["enabled"], c["frequency"], c["time"], c["month_day"]), (0, "Monthly", "06:05", 3))


if __name__ == "__main__":
	unittest.main()
