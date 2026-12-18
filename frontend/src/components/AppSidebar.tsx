import {
  Home,
  Activity,
  ArrowRightLeft,
  Beaker,
  Bell,
  Bug,
  CalendarClock,
  CalendarDays,
  CheckSquare,
  Coins,
  ClipboardList,
  Crosshair,
  Droplets,
  Thermometer,
  FileText,
  Flame,
  Gauge,
  Smartphone,
  History,
  BadgeCheck,
  Images,
  Layers,
  LayoutDashboard,
  LineChart,
  MapPin,
  PanelLeftClose,
  PanelLeftOpen,
  QrCode,
  Scale,
  Search,
  Network,
  Settings,
  ShieldCheck,
  ShieldAlert,
  Sprout,
  UserRoundSearch,
  ClipboardCheck,
  Truck,
  Users,
  Warehouse,
} from "lucide-react";
import { SprayerIcon } from "@/components/SprayerIcon";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarSeparator,
  useSidebar,
} from "@/components/ui/sidebar";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SidebarUser } from "@/components/SidebarUser";
import { routeHash, cropDisplayName, type View } from "@/lib/router";
import { isBlockGrown, useCropProfiles } from "@/lib/crop-profile";
import {
  biologicalsSetUp,
  bootstrap,
  cropEnabled,
  hasBiologicalPopulation,
  hasCapability,
  hasTraps,
} from "@/lib/frappe";
import { VIEW_CAPABILITY } from "@/lib/capabilities";
import { useUnreadNotifications } from "@/hooks/use-notifications";
import { cn } from "@/lib/utils";
import { useEffect, useRef, useState } from "react";
import upandeLogo from "@/assets/Upande_logo.png";

type IconType = React.ComponentType<{ className?: string }>;

type InAppItem = {
  kind: "view";
  view: View;
  label: string;
  icon: IconType;
  hint?: string;
  requireRoles?: string[];
  /** Inverse of ``requireRoles``: hide this item when the user holds any
   *  of these roles. Used to keep store-keeper-only pages hidden from
   *  everyone else. */
  hideForRoles?: string[];
};

type ExternalItem = {
  kind: "link";
  href: string;
  label: string;
  icon: IconType;
  hint?: string;
  requireRoles?: string[];
  hideForRoles?: string[];
};

type NavItem = InAppItem | ExternalItem;

interface NavSection {
  label: string;
  items: NavItem[];
  /** Hide the whole section when the user holds one of these roles —
   *  used to give Store Keepers an exclusive, two-item sidebar
   *  regardless of their other Frappe permissions. */
  hideForRoles?: string[];
}

const STORE_KEEPER_ROLE = "SCP Chemical Store Keeper";
// Crop-protection finances: the same roles the server's FINANCE_ROLES admits.
const FINANCE_ROLES = ["SCP General Manager", "SCP CEO", "System Manager", "Administrator"];
// Personnel (spec P3): the same roles serverscripts/sprayers/api.py and
// serverscripts/scouts/api.py admit. A creator or supervisor is held to their
// rostered farms by the server; the nav only decides whether the page shows.
const SPRAY_PERSONNEL_ROLES = [
  "SCP General Manager",
  "SCP CEO",
  "SCP Spray Plan Creator",
  "SCP Spray Supervisor",
  "System Manager",
  "Administrator",
];
const SCOUT_PERSONNEL_ROLES = [
  "SCP General Manager",
  "SCP CEO",
  "SCP Scouting User",
  "System Manager",
  "Administrator",
];
const EVALUATION_ROLES = ["SCP General Manager", "SCP Scouting Evaluator", "System Manager", "Administrator"];
const PERSONNEL_SECTION: NavSection = {
  label: "Personnel",
  hideForRoles: [STORE_KEEPER_ROLE],
  items: [
    {
      kind: "view",
      view: "scouts",
      label: "Scouts",
      icon: UserRoundSearch,
      requireRoles: SCOUT_PERSONNEL_ROLES,
    },
    {
      // Biological applicators (usually scouts) and their duties. The same people the server's
      // biologicals.bio_request.scope admits: planners, approvers, supervisors, managers.
      kind: "view",
      view: "biological-applicators",
      label: "Biological Applicators",
      icon: Bug,
      requireRoles: [...SPRAY_PERSONNEL_ROLES, "SCP Spray Plan Approver"],
    },
    {
      kind: "view",
      view: "scouting-evaluation",
      label: "Scouting evaluation",
      icon: ClipboardCheck,
      requireRoles: EVALUATION_ROLES,
    },
    {
      kind: "view",
      view: "sprayers",
      label: "Sprayers",
      icon: SprayerIcon,
      requireRoles: SPRAY_PERSONNEL_ROLES,
    },
    {
      kind: "view",
      view: "supervisors",
      label: "Supervisors",
      icon: ClipboardCheck,
      requireRoles: SPRAY_PERSONNEL_ROLES,
    },
    {
      kind: "view",
      view: "teams",
      label: "Teams",
      icon: Users,
      requireRoles: SPRAY_PERSONNEL_ROLES,
    },
  ],
};
// Coverage (spec P2): the scouting data-quality report, open to whoever sees Reports.
const COVERAGE_ITEM: NavItem = {
  kind: "view",
  view: "coverage",
  label: "Coverage",
  icon: Gauge,
};

const REENTRY_ITEM: NavItem = {
  kind: "view",
  view: "reentry",
  label: "Re-entry",
  icon: ShieldAlert,
  // The same roles serverscripts/spray_plan_creator/reentry.ENTRY_ROLES admits.
  requireRoles: [
    "SCP Production Supervisor",
    "SCP General Manager",
    "SCP Spray Plan Creator",
    "SCP Spray Plan Approver",
    "SCP Spray Supervisor",
    "System Manager",
    "Administrator",
  ],
};

// Predator releases and their expected mortality (roses only for now). The roles the
// server's biologicals.release admits to read.
const BIOLOGICALS_ITEM: NavItem = {
  kind: "view",
  view: "biologicals",
  label: "Biologicals",
  icon: Bug,
  requireRoles: [
    "SCP Spray Supervisor",
    "SCP Spray Plan Creator",
    "SCP General Manager",
    "System Manager",
    "Administrator",
  ],
};

// The spray-product catalogue: rates, codes, targets, and which products are still in use.
// Configuration lives under Settings; the catalogue is a working page of its own. The same
// roles the settings admin tabs admit.
const CHEMICALS_ITEM: NavItem = {
  kind: "view",
  view: "chemicals",
  label: "Chemicals",
  icon: Beaker,
  requireRoles: ["SCP General Manager", "System Manager", "Administrator"],
};

// Every crop gets its own Approvals: the page is opened under the crop's route
// and lists only plans for places growing that crop.
const APPROVALS_ITEM: NavItem = {
  kind: "view",
  view: "approvals",
  label: "Approvals",
  icon: CheckSquare,
  requireRoles: ["SCP General Manager", "SCP Spray Plan Approver"],
};

// Every crop has a plan page too. Block-grown crops (avocado, coffee, any new crop)
// share this one; roses keep the greenhouse/bed Application Plan in ROSE_NAV.
const BLOCK_PLAN_ITEM: NavItem = {
  kind: "view",
  view: "application-plan",
  label: "Application Floor Plan",
  icon: ClipboardList,
};

const STRUCTURE_ITEM: NavItem = { kind: "view", view: "structure", label: "Farm structure", icon: Network };

// Spray-workflow pages every crop needs (stock, loaning, procurement, schedule).
const SCHEDULE_ITEM: NavItem = {
  // Plans, crews and crew leave as a calendar or a Gantt, and the weekly
  // scout plan. The server's schedule.SCHEDULE_ROLES plus scout_plan's
  // SCP Scouting User (who sees only the Scout plan view).
  kind: "view",
  view: "schedule",
  label: "Schedule",
  icon: CalendarDays,
  requireRoles: [
    "SCP Spray Plan Creator",
    "SCP Spray Plan Approver",
    "SCP Spray Supervisor",
    "SCP General Manager",
    "SCP CEO",
    "SCP Scouting User",
    "System Manager",
    "Administrator",
  ],
};

const CHEMICAL_STOCK_ITEM: NavItem = {
  kind: "view",
  view: "creator-stock",
  label: "Chemical Stock",
  icon: Warehouse,
  requireRoles: ["SCP Spray Plan Creator"],
};

const LOANING_ITEM: NavItem = {
  kind: "view",
  view: "chemical-loaning",
  label: "Chemical Loaning",
  icon: ArrowRightLeft,
  requireRoles: ["SCP Spray Plan Creator", "SCP General Manager"],
};

const PROCUREMENT_ITEM: NavItem = {
  // The store keeper is included: the general store's pool, and who is owed
  // it, is their view of this page.
  kind: "view",
  view: "procurement",
  label: "Procurement",
  icon: Scale,
  requireRoles: [
    "SCP Spray Plan Creator",
    "SCP General Manager",
    STORE_KEEPER_ROLE,
  ],
};

const POSTPONEMENTS_ITEM: NavItem = {
  // Supervisors declare here and approvers decide, so both see it.
  kind: "view",
  view: "postponements",
  label: "Postponements",
  icon: CalendarClock,
  requireRoles: [
    "SCP Spray Supervisor",
    "SCP Spray Plan Approver",
    "SCP General Manager",
  ],
};

const TANK_MIXES_ITEM: NavItem = { kind: "view", view: "tank-mixes", label: "Tank Mixes", icon: Layers };

// Store-Keeper exclusive section — only role that sees it, and the ONLY section
// visible when the user holds the Store Keeper role (every other section sets
// hideForRoles=[STORE_KEEPER_ROLE]). Every crop has stores: roses, avocado, coffee, the rest.
const STORES_SECTION: NavSection = {
  label: "Stores",
  items: [
    {
      kind: "view",
      view: "spray-plan-transfers",
      label: "Spray Plan Transfers",
      icon: Truck,
      requireRoles: [STORE_KEEPER_ROLE],
    },
    {
      kind: "view",
      view: "chemical-dashboard",
      label: "Chemical Dashboard",
      icon: Beaker,
      requireRoles: [STORE_KEEPER_ROLE],
    },
    {
      kind: "view",
      view: "labels",
      label: "Labels",
      icon: QrCode,
      requireRoles: [STORE_KEEPER_ROLE],
    },
    // Store keepers own the general store's pool on Procurement; their section is the
    // only one they see, so the page is listed here for them.
    { ...PROCUREMENT_ITEM, requireRoles: [STORE_KEEPER_ROLE] },
    {
      kind: "view",
      view: "chemical-progress",
      label: "Chemical Progress",
      icon: Activity,
      // Read-only for GM and creators; the server holds them to their farms.
      requireRoles: [
        STORE_KEEPER_ROLE,
        "SCP General Manager",
        "SCP Spray Plan Creator",
        "System Manager",
        "Administrator",
      ],
    },
  ],
};

// The pages every crop has, whatever its mapping pattern (trees: block > tree, triads:
// block > Hexa > triad, zones: greenhouse > bed/zone). Each crop's nav spreads
// standardScoutingSections() and layers its own extras on, so a new crop gets all of them
// without touching this file. Pages with no data for a crop still open onto an empty state.
export const STANDARD_OVERVIEW_ITEMS: NavItem[] = [
  { kind: "view", view: "dashboard", label: "Dashboards", icon: LayoutDashboard },
  { kind: "view", view: "trends", label: "Trends", icon: LineChart },
];
export const STANDARD_SCOUTING_ITEMS: NavItem[] = [
  { kind: "view", view: "scouting-map", label: "Scouting Map", icon: Sprout },
  { kind: "view", view: "observations", label: "Observations", icon: Search },
  { kind: "view", view: "heatmaps", label: "Heatmaps", icon: Flame },
  { kind: "view", view: "traps", label: "Traps", icon: Crosshair },
  { kind: "view", view: "gallery", label: "Visual findings", icon: Images },
  // Finds a scout checked, awaiting a manager's verdict. The roles the server's
  // confirmation.MANAGER_ROLES admits.
  {
    kind: "view",
    view: "confirmations",
    label: "Confirmations",
    icon: BadgeCheck,
    requireRoles: ["SCP General Manager", "SCP Farm Manager", "SCP Spray Plan Creator", "System Manager", "Administrator"],
  },
];
/** The views every crop's rail carries (for tests and for anything that must agree with the rail). */
export const STANDARD_SCOUTING_VIEWS: View[] = [...STANDARD_OVERVIEW_ITEMS, ...STANDARD_SCOUTING_ITEMS].flatMap(
  (i) => (i.kind === "view" ? [i.view] : []),
);

function standardScoutingSections(
  opts: {
    hideForRoles?: string[];
    relabel?: Partial<Record<View, string>>;
    extras?: { after: View; item: NavItem }[];
  } = {},
): NavSection[] {
  const { hideForRoles, relabel = {}, extras = [] } = opts;
  const build = (std: NavItem[]): NavItem[] =>
    std.flatMap((it) => {
      if (it.kind !== "view") return [it];
      const base = relabel[it.view] ? { ...it, label: relabel[it.view]! } : it;
      return [base, ...extras.filter((e) => e.after === it.view).map((e) => e.item)];
    });
  return [
    { label: "Overview", ...(hideForRoles ? { hideForRoles } : {}), items: build(STANDARD_OVERVIEW_ITEMS) },
    { label: "Scouting", ...(hideForRoles ? { hideForRoles } : {}), items: build(STANDARD_SCOUTING_ITEMS) },
  ];
}

const ROSE_NAV: NavSection[] = [
  STORES_SECTION,
  ...standardScoutingSections({
    hideForRoles: [STORE_KEEPER_ROLE],
    // Roses are scouted per greenhouse, and have the spray-coverage and dew-point views too.
    relabel: { "scouting-map": "Scouting" },
    extras: [
      { after: "scouting-map", item: { kind: "view", view: "spraying", label: "Spraying", icon: Droplets } },
      { after: "traps", item: { kind: "view", view: "dew-point", label: "Dew point", icon: Thermometer } },
    ],
  }),
  {
    label: "Crop Protection",
    hideForRoles: [STORE_KEEPER_ROLE],
    items: [
      {
        kind: "view",
        view: "application-plan",
        label: "Application Floor Plan",
        icon: ClipboardList,
      },
      SCHEDULE_ITEM,
      REENTRY_ITEM,
      BIOLOGICALS_ITEM,
      CHEMICALS_ITEM,
      CHEMICAL_STOCK_ITEM,
      LOANING_ITEM,
      PROCUREMENT_ITEM,
      APPROVALS_ITEM,
      POSTPONEMENTS_ITEM,
      {
        kind: "view",
        view: "settings",
        label: "Settings",
        icon: Settings,
        // Open to everyone: the Accessibility tab is a per-viewer preference.
        // The page itself shows the admin tabs only to these roles.
      },
      { ...STRUCTURE_ITEM, requireRoles: ["SCP General Manager", "System Manager", "Administrator"] },
      {
        kind: "view",
        view: "historical",
        label: "Historical",
        icon: History,
      },
      TANK_MIXES_ITEM,
    ],
  },
  {
    label: "Reports",
    hideForRoles: [STORE_KEEPER_ROLE],
    items: [
      { kind: "view", view: "reports", label: "Reports", icon: FileText },
      {
        kind: "view",
        view: "finances",
        label: "Finances",
        icon: Coins,
        requireRoles: FINANCE_ROLES,
      },
      COVERAGE_ITEM,
      // Varieties is hidden until the page is finished. The route and the page are
      // still here, so restoring it is one line — reachable meanwhile by URL for
      // whoever is working on it.
    ],
  },
  PERSONNEL_SECTION,
];

// Avocado is its own app: a parallel sidebar reached via the crop switcher.
// It reuses the rose page components forced to crop = Avocado, so avocado
// gets its own dashboards/trends/scouting scoped to avocado farms.
// It reuses the rose page components forced to the crop in the route, so the
// crop gets its own dashboards/trends/scouting scoped to its farms.
const AVOCADO_NAV: NavSection[] = [
  STORES_SECTION,
  ...standardScoutingSections({ hideForRoles: [STORE_KEEPER_ROLE] }),
  {
    label: "Crop Protection",
    hideForRoles: [STORE_KEEPER_ROLE],
    items: [
      // One page to observe and plan: the pest map on the left, the blocks and a plan per
      // block on the right, sent to approval together (the old Spray Plan merged in).
      BLOCK_PLAN_ITEM,
      APPROVALS_ITEM,
      REENTRY_ITEM,
      CHEMICALS_ITEM,
      SCHEDULE_ITEM,
      CHEMICAL_STOCK_ITEM,
      LOANING_ITEM,
      PROCUREMENT_ITEM,
      POSTPONEMENTS_ITEM,
      TANK_MIXES_ITEM,
    ],
  },
  {
    label: "Reports",
    hideForRoles: [STORE_KEEPER_ROLE],
    items: [
      { kind: "view", view: "reports", label: "Reports", icon: FileText },
      {
        kind: "view",
        view: "finances",
        label: "Finances",
        icon: Coins,
        requireRoles: FINANCE_ROLES,
      },
      COVERAGE_ITEM,
    ],
  },
  PERSONNEL_SECTION,
  {
    // Settings is per-crop now: this crop's spray-plan overrides, its farms'
    // rosters and map, its thresholds and ordering. The site-wide tabs are
    // still here, marked as such, so nobody has to go to roses to find them.
    label: "Settings",
    hideForRoles: [STORE_KEEPER_ROLE],
    items: [
      { kind: "view", view: "settings", label: "Settings", icon: Settings },
      STRUCTURE_ITEM,
    ],
  },
];

// Coffee (block > Hexa > triad): the standard pages plus the block plan.
const COFFEE_NAV: NavSection[] = [
  STORES_SECTION,
  ...standardScoutingSections({ hideForRoles: [STORE_KEEPER_ROLE] }),
  {
    label: "Crop Protection",
    hideForRoles: [STORE_KEEPER_ROLE],
    items: [BLOCK_PLAN_ITEM, APPROVALS_ITEM, REENTRY_ITEM, CHEMICALS_ITEM, SCHEDULE_ITEM, CHEMICAL_STOCK_ITEM, LOANING_ITEM, PROCUREMENT_ITEM, POSTPONEMENTS_ITEM, TANK_MIXES_ITEM],
  },
  {
    label: "Reports",
    hideForRoles: [STORE_KEEPER_ROLE],
    items: [
      { kind: "view", view: "reports", label: "Reports", icon: FileText },
      {
        kind: "view",
        view: "finances",
        label: "Finances",
        icon: Coins,
        requireRoles: FINANCE_ROLES,
      },
      COVERAGE_ITEM,
    ],
  },
  PERSONNEL_SECTION,
  {
    // Settings is per-crop now: this crop's spray-plan overrides, its farms'
    // rosters and map, its thresholds and ordering. The site-wide tabs are
    // still here, marked as such, so nobody has to go to roses to find them.
    label: "Settings",
    hideForRoles: [STORE_KEEPER_ROLE],
    items: [
      { kind: "view", view: "settings", label: "Settings", icon: Settings },
      STRUCTURE_ITEM,
    ],
  },
];

// Generic scouting nav for any crop that isn't rose and has no bespoke nav
// yet — so a newly-scouted crop appears with a working sidebar automatically.
const DEFAULT_CROP_NAV: NavSection[] = [
  STORES_SECTION,
  ...standardScoutingSections({ hideForRoles: [STORE_KEEPER_ROLE] }),
  {
    label: "Crop Protection",
    hideForRoles: [STORE_KEEPER_ROLE],
    items: [BLOCK_PLAN_ITEM, APPROVALS_ITEM, REENTRY_ITEM, CHEMICALS_ITEM, SCHEDULE_ITEM, CHEMICAL_STOCK_ITEM, LOANING_ITEM, PROCUREMENT_ITEM, POSTPONEMENTS_ITEM, TANK_MIXES_ITEM],
  },
  {
    label: "Reports",
    hideForRoles: [STORE_KEEPER_ROLE],
    items: [
      {
        kind: "view",
        view: "finances",
        label: "Finances",
        icon: Coins,
        requireRoles: FINANCE_ROLES,
      },
      COVERAGE_ITEM,
    ],
  },
  PERSONNEL_SECTION,
  {
    label: "Settings",
    hideForRoles: [STORE_KEEPER_ROLE],
    items: [
      { kind: "view", view: "settings", label: "Settings", icon: Settings },
      STRUCTURE_ITEM,
    ],
  },
];

// IT monitor: the phone fleet. Not crop-scoped, so every crop's rail carries the
// same section; the roles are the ones serverscripts/it_monitor/dashboard admits.
export const IT_VIEW_ROLES = ["SCP IT", "System Manager", "SCP General Manager", "Administrator"];
const IT_SECTION: NavSection = {
  label: "IT",
  hideForRoles: [STORE_KEEPER_ROLE],
  items: [
    {
      kind: "view",
      view: "it",
      label: "IT monitor",
      icon: Smartphone,
      requireRoles: IT_VIEW_ROLES,
    },
  ],
};

// Farm access (who creates plans and who supervises sprays, per farm) is a
// site-wide admin page. It sits right under Settings wherever a crop's rail has
// one, and only the roles the backend admits ever see it.
export const FARM_ACCESS_ITEM: NavItem = {
  kind: "view",
  view: "spray-plan-access",
  label: "Farm access",
  icon: ShieldCheck,
  requireRoles: ["SCP General Manager", "System Manager", "Administrator"],
};

function withFarmAccess(sections: NavSection[]): NavSection[] {
  return sections.map((sec) => {
    const at = sec.items.findIndex((it) => it.kind === "view" && it.view === "settings");
    if (at < 0) return sec;
    const items = [...sec.items];
    items.splice(at + 1, 0, FARM_ACCESS_ITEM);
    return { ...sec, items };
  });
}

export function navForCrop(crop: string): NavSection[] {
  // Any other block-grown crop (avocado, pivot vegetables) gets the block nav; the
  // crop's stations decide, not its name.
  const base =
    crop === "rose" ? ROSE_NAV
    : crop === "coffee" ? COFFEE_NAV
    : isBlockGrown(crop) ? AVOCADO_NAV
    : DEFAULT_CROP_NAV;
  return settingsLast(withoutEmptyPages([...withFarmAccess(base), IT_SECTION], crop));
}

/** Whether a view is switched on for this site and crop: its capability is on and, for
 *  Traps, the crop has a trap. Hidden, not greyed: the item is not in the rail at all. */
function viewAvailable(view: View, crop: string): boolean {
  const cap = VIEW_CAPABILITY[view];
  if (cap && !hasCapability(cap)) return false;
  if (view === "traps" && !hasTraps(crop)) return false;
  if (!biologicalViewAvailable(view, crop)) return false;
  return true;
}

/** Biologicals: only once predators are set up (Settings links them to an Item Group); the
 *  applicators page also needs population for the crop (bed, tree or hexa). See
 *  serverscripts/biologicals/availability.py. */
function biologicalViewAvailable(view: View, crop: string): boolean {
  if (view === "biologicals") return biologicalsSetUp();
  if (view === "biological-applicators") return hasBiologicalPopulation(crop);
  return true;
}

/** Pages the site has switched off (Settings > Site) or that need data the crop doesn't
 *  have yet (Traps until one of the crop's farms has a trap: bootstrap `trap_crops`) are
 *  left out. A section left empty is dropped. A crop the site does not run has no rail. */
function withoutEmptyPages(sections: NavSection[], crop: string): NavSection[] {
  if (!cropEnabled(crop)) return [];
  return sections
    .map((sec) => ({
      ...sec,
      items: sec.items.filter((it) => it.kind !== "view" || viewAvailable(it.view, crop)),
    }))
    .filter((sec) => sec.items.length > 0);
}

/** The views that make up a rail's Settings section. */
const SETTINGS_VIEWS = new Set<View>(["settings", "spray-plan-access", "structure"]);

/** Settings sits at the very bottom of every rail: the settings views are lifted out of whatever
 *  section declares them (each keeps its own role rules) into one last "Settings" section, and a
 *  section left empty is dropped. */
function settingsLast(sections: NavSection[]): NavSection[] {
  const settings: NavItem[] = [];
  const rest: NavSection[] = [];
  // A role every source section hides from (the store keeper, whose rail is Stores only)
  // does not see the lifted section either.
  let hide: string[] | null = null;
  for (const sec of sections) {
    const keep = sec.items.filter((it) => !(it.kind === "view" && SETTINGS_VIEWS.has(it.view)));
    const lifted = sec.items.filter((it) => it.kind === "view" && SETTINGS_VIEWS.has(it.view));
    if (lifted.length) {
      settings.push(...lifted);
      const own = sec.hideForRoles ?? [];
      hide = hide === null ? [...own] : hide.filter((r) => own.includes(r));
    }
    if (keep.length) rest.push(keep.length === sec.items.length ? sec : { ...sec, items: keep });
  }
  if (!settings.length) return rest;
  return [...rest, { label: "Settings", ...(hide && hide.length ? { hideForRoles: hide } : {}), items: settings }];
}

function userHasAnyRole(required: string[] | undefined, userRoles: string[]): boolean {
  if (!required || required.length === 0) return true;
  return required.some((r) => userRoles.includes(r));
}

// Roles that override Store-Keeper-only lockdown — a person who's BOTH a
// Store Keeper AND a System Manager / Administrator / General Manager
// stays a full user; only somebody whose elevated access is exclusively
// "SCP Chemical Store Keeper" gets the trimmed two-page sidebar.
const ELEVATED_ROLES = ["System Manager", "Administrator", "SCP General Manager"];

function isStoreKeeperExclusive(userRoles: string[]): boolean {
  if (!userRoles.includes(STORE_KEEPER_ROLE)) return false;
  return !ELEVATED_ROLES.some((r) => userRoles.includes(r));
}

function isHiddenForUser(
  hideForRoles: string[] | undefined,
  userRoles: string[],
): boolean {
  if (!hideForRoles || hideForRoles.length === 0) return false;
  // ``hideForRoles: [Store Keeper]`` is special — it only kicks in when
  // the user holds Store Keeper *exclusively* (no elevated override
  // role). That way a System Manager who also has Store Keeper still
  // sees every section.
  if (
    hideForRoles.length === 1 &&
    hideForRoles[0] === STORE_KEEPER_ROLE
  ) {
    return isStoreKeeperExclusive(userRoles);
  }
  return hideForRoles.some((r) => userRoles.includes(r));
}

/** Whether this user may open `view` under `crop`, by the SAME rules the
 *  sidebar uses to show or hide it.
 *
 *  Hiding a link is not access control: the sidebar hid Approvals from anyone
 *  without an approver role, but `#/rose/approvals` typed into the address bar
 *  still rendered the page — it only looked empty because the server refused
 *  the data. Exported so `App.tsx` can gate the route off the very same nav
 *  definition, rather than a second copy of the rule that drifts from this one.
 *
 *  A view that appears in no nav section is unrestricted: plenty of routes are
 *  reached by drill-down rather than a sidebar link, and defaulting those to
 *  "denied" would break navigation the moment someone adds a page.
 */
export function canOpenView(view: View, crop: string, userRoles: string[]): boolean {
  // 0. What the site runs, before any role: a crop or area the site has switched off is
  //    closed to everyone, by URL as much as by link. (The server refuses the data too.)
  if (!cropEnabled(crop)) return false;
  const cap = VIEW_CAPABILITY[view];
  if (cap && !hasCapability(cap)) return false;
  if (!biologicalViewAvailable(view, crop)) return false;

  // 1. The crop the user is actually in. A section hidden from them hides every
  //    view inside it, whatever the item says. A view listed in more than one
  //    section (Procurement sits under Stores for store keepers AND under Crop
  //    Protection for GMs and planners) opens when ANY listing lets the user in:
  //    the first listing alone must not lock everyone else out.
  let listed = false;
  for (const section of navForCrop(crop)) {
    const owns = section.items.some((i) => i.kind === "view" && i.view === view);
    if (!owns) continue;
    listed = true;
    if (isHiddenForUser(section.hideForRoles, userRoles)) continue;
    for (const item of section.items) {
      if (item.kind !== "view" || item.view !== view) continue;
      if (
        userHasAnyRole(item.requireRoles, userRoles) &&
        !isHiddenForUser(item.hideForRoles, userRoles)
      ) {
        return true;
      }
    }
  }
  if (listed) return false;

  // 2. Not in this crop's nav — but a restriction declared for the same view
  //    under ANY crop still applies. A view one crop's nav restricts must not
  //    open to everyone under a crop that does not list it: the same hole,
  //    one URL along. A rule declared once should not have to be
  //    repeated per crop to keep working.
  for (const nav of [ROSE_NAV, AVOCADO_NAV, COFFEE_NAV, DEFAULT_CROP_NAV, [IT_SECTION]]) {
    for (const section of nav) {
      for (const item of section.items) {
        if (item.kind !== "view" || item.view !== view) continue;
        if (item.requireRoles?.length) {
          return userHasAnyRole(item.requireRoles, userRoles);
        }
      }
    }
  }

  // 3. Genuinely unrestricted: reached by drill-down rather than a sidebar
  //    link, and nothing anywhere declares a role for it.
  return true;
}

/** The sidebar's own label for `view` and the section it sits under, so the
 *  route fallback can title a page whose code is still loading with the very
 *  words the operator just clicked. The crop's nav first, then any crop's;
 *  `null` for a view no sidebar lists (Notifications, drill-downs). */
export function viewNavMeta(
  view: View,
  crop: string,
): { label: string; section: string } | null {
  for (const nav of [navForCrop(crop), ROSE_NAV, AVOCADO_NAV, COFFEE_NAV, DEFAULT_CROP_NAV, [IT_SECTION]]) {
    for (const section of nav) {
      for (const item of section.items) {
        if (item.kind === "view" && item.view === view) {
          return { label: item.label, section: section.label };
        }
      }
    }
  }
  return null;
}

/** The crop the rail is scoped to, for the brand subtitle. The route carries it
 *  lower-cased and singular ("rose"); the chip names the crop the way the farm
 *  says it — "Roses" — and an unknown or missing crop falls back to naming the
 *  app rather than showing an empty line. */
function cropLabel(crop: string): string {
  const c = (crop || "").trim();
  if (!c) return "Scouting & Crop Protection";
  const name = cropDisplayName(c);
  return /s$/i.test(name) ? name : name + "s";
}

export function AppSidebar({
  crop,
  routeSegment,
  label,
  view,
  onNavigate,
}: {
  /** the crop whose nav applies (a crop group's: its representative crop) */
  crop: string;
  /** the route's first segment the links keep (a crop group's slug); defaults to `crop` */
  routeSegment?: string;
  /** the subtitle under the brand (a crop group's name); defaults to the crop's */
  label?: string;
  view: View;
  onNavigate: (next: View) => void;
}) {
  const segment = routeSegment || crop;
  const { state, toggle, highlightCollapse } = useSidebar();
  const collapsed = state === "collapsed";
  const { unread: unreadNotifications } = useUnreadNotifications();
  const roles = bootstrap().roles || [];

  useCropProfiles(); // re-render once the crop profiles (block vs greenhouse) land
  const nav = navForCrop(crop);

  // Show the footer "pocket" shadow only while nav items remain hidden below
  // the fold; hide it once the list is scrolled to the end (or fully fits).
  const navRef = useRef<HTMLDivElement>(null);
  const [moreBelow, setMoreBelow] = useState(false);
  useEffect(() => {
    const vp = navRef.current?.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    );
    if (!vp) return;
    const update = () =>
      setMoreBelow(vp.scrollHeight - vp.scrollTop - vp.clientHeight > 1);
    update();
    vp.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(vp);
    if (vp.firstElementChild) ro.observe(vp.firstElementChild);
    return () => {
      vp.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, [crop, collapsed]);

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        {/* Brand — reference `.topbar__brand`: prominent logo, thin divider,
            product name with an uppercase let-spaced eyebrow subtitle. */}
        <div className="flex items-center gap-2.5 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:gap-0">
          {/* Logo links back to the Frappe desk (/app). */}
          <a
            href="/app"
            title="Open Frappe Desk"
            className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-full bg-background p-1.5 ring-1 ring-border/60 transition-[box-shadow] hover:ring-2 hover:ring-border group-data-[collapsible=icon]:size-[3rem]"
          >
            <img
              src={upandeLogo}
              alt="Upande"
              className="size-full object-contain"
            />
          </a>
          {/* Thin divider, reference `.topbar__divider`. */}
          <div className="h-6 w-px shrink-0 bg-border group-data-[collapsible=icon]:hidden" />
          {/* Always rendered, hidden via CSS so the width animation plays
              around it without React inserting/removing nodes mid-transition. */}
          <div
            className={cn(
              "grid min-w-0 flex-1 text-left leading-tight",
              // `hidden` is not animatable, so the name vanished on the first
              // frame and the rail spent the next 260ms closing over the space
              // it left. A 1fr -> 0fr column never measures the text, so there
              // is nothing for it to jump to either.
              "overflow-hidden",
              "grid-cols-[1fr] opacity-100",
              "group-data-[collapsible=icon]:grid-cols-[0fr] group-data-[collapsible=icon]:opacity-0",
            )}
          >
            <span className="truncate text-sm font-semibold tracking-[-0.01em] text-foreground">
              Upande SCP
            </span>
            <span className="mt-0.5 truncate text-[10px] font-medium uppercase tracking-[0.16em] text-[var(--sd-quiet)]">
              {label || cropLabel(crop)}
            </span>
          </div>
        </div>
      </SidebarHeader>
      <SidebarSeparator />
      <SidebarContent
        ref={navRef}
        className="overflow-hidden p-0 group-data-[collapsible=icon]:p-0"
      >
        <ScrollArea
          className={cn(
            "h-full w-full",
            // Radix wraps viewport content in a `display: table` div, which
            // sizes to its content rather than to the viewport. Collapsed, the
            // labels are hidden but still measure, so that div keeps the
            // EXPANDED width — 108px of column inside a 37px rail — and every
            // row is laid out against its left edge instead of the rail's
            // centre. Forcing it to block lets it take the rail's width, so
            // the rows have somewhere symmetrical to sit.
            "group-data-[collapsible=icon]:[&>[data-radix-scroll-area-viewport]>div]:!block",
          )}
        >
          <div
            className={cn(
              "flex flex-col gap-1 p-2",
              // Collapsed, this padding IS the centring. A row is 27.2px in
              // a 51px rail, so it wants (51 - 27.2) / 2 = 11.9px either
              // side, less the 1px the scroll viewport insets. Centring with
              // items-center instead would move each row independently while
              // their widths differ mid-transition, which is the ripple.
              "group-data-[collapsible=icon]:p-[0.8rem]",
            )}
          >
            {nav.map((section) => {
              if (isHiddenForUser(section.hideForRoles, roles)) return null;
              const visibleItems = section.items.filter(
                (item) =>
                  userHasAnyRole(item.requireRoles, roles) &&
                  !isHiddenForUser(item.hideForRoles, roles),
              );
              if (visibleItems.length === 0) return null;
              return (
                <SidebarGroup key={section.label}>
                  <SidebarGroupLabel>{section.label}</SidebarGroupLabel>
                  <SidebarGroupContent>
                    <SidebarMenu>
                      {visibleItems.map((item) => {
                        const Icon = item.icon;
                        const active =
                          item.kind === "view" ? view === item.view : false;
                        return (
                          <SidebarMenuItem key={`${item.kind}:${item.label}`}>
                            <SidebarMenuButton
                              asChild
                              isActive={active}
                              title={item.hint || item.label}
                            >
                              {item.kind === "view" ? (
                                <a
                                  href={routeHash({ crop: segment, view: item.view })}
                                  onClick={(e) => {
                                    e.preventDefault();
                                    onNavigate(item.view);
                                  }}
                                >
                                  <Icon className="h-4 w-4" />
                                  <span>{item.label}</span>
                                </a>
                              ) : (
                                <a href={item.href}>
                                  <Icon className="h-4 w-4" />
                                  <span>{item.label}</span>
                                </a>
                              )}
                            </SidebarMenuButton>
                          </SidebarMenuItem>
                        );
                      })}
                    </SidebarMenu>
                  </SidebarGroupContent>
                </SidebarGroup>
              );
            })}
          </div>
        </ScrollArea>
      </SidebarContent>
      {/* Boundary "pocket" cue — a subtle top shadow shown ONLY while nav
          items remain hidden below the fold (moreBelow); it fades out once
          the list is scrolled to the end or fully fits. Works collapsed too. */}
      <SidebarFooter
        className={cn(
          "transition-shadow duration-200",
          moreBelow &&
            "border-t border-sidebar-border shadow-[0_-6px_14px_-10px_var(--sd-edge)]",
        )}
      >
        {/* Notifications — a normal sidebar item, pinned to the footer rather
            than the crop nav above: they are not crop-scoped, so listing them
            per crop would imply they were. */}
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              isActive={view === "notifications"}
              onClick={() => onNavigate("notifications")}
              title={
                unreadNotifications
                  ? `${unreadNotifications} unread notification${unreadNotifications === 1 ? "" : "s"}`
                  : "Notifications"
              }
            >
              <Bell className="h-4 w-4" />
              <span>Notifications</span>
              {unreadNotifications > 0 && (
                <span className="ml-auto flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--sd-data-red)] px-1 text-[0.6rem] font-semibold leading-none text-white">
                  {unreadNotifications > 99 ? "99+" : unreadNotifications}
                </span>
              )}
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <SidebarSeparator />

        {/* Collapse — a normal sidebar item (icon + label), pinned here. */}
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              onClick={toggle}
              title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              // A page (the field planner) can point this button out: a ring that
              // pulses, never an accent strip.
              data-highlight={highlightCollapse && !collapsed ? "true" : undefined}
              className={
                highlightCollapse && !collapsed
                  ? "ring-2 ring-foreground ring-offset-2 ring-offset-sidebar animate-pulse"
                  : undefined
              }
            >
              {collapsed ? (
                <PanelLeftOpen className="h-4 w-4" />
              ) : (
                <PanelLeftClose className="h-4 w-4" />
              )}
              <span>{collapsed ? "Expand" : "Collapse"}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <SidebarSeparator />

        {/* Back to Desk, beside the profile chip: a full page load out of this
            app and into Frappe's own workspace at /app. It sits here rather
            than in the nav above because it is not one of this app's surfaces —
            and because somebody new to the app has to be able to leave it
            without hunting. A plain <a href>, deliberately: the desk is a
            different document, not a hash route.

            No loading cover on the way out. `scp_desk.js` raises one going the
            other way, into /scp_app, because Frappe shows nothing on that
            crossing — but leaving for /app raises Frappe's own splash the
            moment it starts loading, and two covers handing over to each other
            is one more than the crossing needs. */}
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              asChild
              title="Back to Desk — the Frappe workspace at /app"
            >
              <a href="/app">
                <Home className="h-4 w-4" />
                <span>Back to Desk</span>
              </a>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <SidebarSeparator />
        <SidebarUser />
      </SidebarFooter>
    </Sidebar>
  );
}
