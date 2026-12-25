import assert from "node:assert/strict";

// Ontario Regulation 665/98 ss. 67–79 and 82, classes in s. 69, read with
// O. Reg. 670/98 tables 1, 2, 5–8 and the 2026 species tables. A season
// title is for display. Clients receive explicit methods on each record.
const bows = ["bow", "crossbow"];
const guns = ["rifle", "shotgun", "muzzle"];
const regular = [...guns, ...bows];
const classMethods = {
  archery: bows,
  "muzzle-archery": ["muzzle", ...bows],
  limited: ["shotgun", "muzzle", ...bows],
  "controlled-gun": guns,
  "muzzle-only": ["muzzle"],
  "shotgun-muzzle": ["shotgun", "muzzle"],
  regular,
  draw: regular,
};
function methods(r) {
  if (r.mode !== "open") return [];
  if (r.seasonType === "falconry") return ["falconry"];
  if (r.kind === "bird") return ["shotgun", ...bows]; // SOR/2022-105 s. 37
  if (r.source === "turkey") return r.seasonType === "fall-archery" ? bows : ["shotgun", "muzzle", ...bows];
  if (r.source === "bear") return r.zone === "7A" ? classMethods["muzzle-archery"] : regular;
  if (r.species === "Snowshoe Hare") return [...regular, "air", "snare"];
  // O. Reg. 665/98 s. 78.2(3) explicitly includes muzzle-loading shotguns.
  if (r.species === "Double-crested Cormorant") return ["shotgun", "muzzle"];
  if (r.species === "Ring-necked Pheasant") return ["shotgun", "muzzle", ...bows];
  if (["small-game", "wolf-coyote"].includes(r.source)) return [...regular, "air"];
  assert(Object.hasOwn(classMethods, r.seasonType), "Unclassified row " + r.id);
  return classMethods[r.seasonType];
}

// Deliberately enumerated exclusions. A failed import or a future gap must
// never silently turn into a legal closure. Reconcile these with each new
// publication before promoting an edition. "visitor" includes other provinces.
const omissions = [
  ["small-game", "Arctic Fox|Ptarmigan", "5-15,19-23,28-95"],
  ["small-game", "Cottontail|European Hare|Gray Partridge", "1-35,38-41,51"],
  ["small-game", "Fox Squirrel|Gray Squirrel", "1-4,16-18,24-27,51"],
  ["small-game", "Sharp-tailed Grouse", "51,68,69A,70-95"],
  [
    "small-game",
    "Ruffed Grouse|Spruce Grouse|Ring-necked Pheasant|Double-crested Cormorant|Snowshoe Hare|Raccoon|Opossum|Red Fox|Skunk|Weasel",
    "51",
  ],
  ["wolf-coyote", "Wolf|Coyote", "1B,11C,51"],
  ["turkey", "Wild Turkey", "1-35,37-41,43,44,51,66B,83B,83C"],
  ["bear", "Black Bear", "1B,11C,20,51,65,70,77-81,82B,82C,85-95"],
  ["elk", "Elk", "1-56,59,63B,64-95"],
  ["deer", "White-tailed Deer", "1A,1B,1D,11C,20,51,95", "resident"],
  ["deer", "White-tailed Deer", "1-5,11B,11C,13-20,21A,51,76-81,85-92,93A,93B,94,95", "visitor"],
  ["moose", "Moose", "1B,10,11C,20,43-45,51,64,66-95", "resident"],
  ["moose", "Moose", "1B,10,11C,20,43-95", "visitor"],
  // WMU 51 is outside all four listed federal districts. Do not assign a
  // district or infer a federal closure. Retain it as a verification gap.
  ["migratory", "Sandhill Crane", "1C,2-22,31-35,38,44,46,49,50,53-59"],
];

const closed = (id, source, species, zone, resident, district) => ({
  id: "hunt-26-" + id,
  zone,
  source,
  species,
  resident,
  district,
  kind: source === "migratory" ? "bird" : "hunt",
  seasonType: "none",
  mode: "closed",
  season: "No regular open season listed for this area and residency.",
  windows: [],
  methods: [],
  requirements: [],
  limits: [],
});

function matches(zone, code) {
  const n = parseInt(code, 10);
  return zone.split(",").some((part) => {
    const [lo, hi] = part.split("-").map(Number);
    if (hi) return lo <= n && n <= hi;
    return lo ? lo === n : code.startsWith(part);
  });
}

export function huntingMap(base) {
  assert.equal(base.from, "2026-04-01", "Recheck method classes, scope and exceptions for the new edition");
  assert.equal(base.through, "2027-03-31");
  assert.equal(base.federalFrom, "2026-08-01");
  assert.equal(base.federalThrough, "2027-07-31");
  assert.equal(new Set(base.units).size, 151, "Check the WMU list");
  const rules = base.rules.map((r) => {
    const rule = { ...r, methods: methods(r), requirements: [...r.requirements] };
    if (r.summerLicence) {
      assert.deepEqual(r.windows, [[base.from, base.through]]);
      rule.yearRound = true;
    }
    // Tags and ordinary licence requirements apply even during a regular
    // open season. Reserve amber for additional conditions on that season.
    rule.conditional = !!(
      r.controlled ||
      r.canadian ||
      r.mode === "unknown" ||
      ["draw", "falconry"].includes(r.seasonType) ||
      r.id === "hunt-26-265" ||
      (r.source === "bear" && ["82A", "84"].includes(r.zone))
    );
    if (r.id === "hunt-26-deer-regular-fn1")
      rule.requirements[1] = "Rifles are excluded by footnote 1 of the general deer season table.";
    if (r.source === "wolf-coyote") {
      // The township exclusion applies to a subset of each season's WMUs.
      rule.requirements[0] = "An Ontario small game licence is required.";
      if (!rule.yearRound)
        rule.requirements[1] =
          "Use a 2026 wolf/coyote tag through December 31. A 2027 tag is required from January 1 through March 31. Report your hunt.";
    }
    if (r.id === "hunt-26-093") {
      // WMU 54's park exclusion is displayed only in that unit.
      rule.requirements = rule.requirements.filter((text) => !text.includes("WMU 54"));
    }
    if (r.source === "moose" && !r.controlled)
      rule.requirements.push(
        "Bull and cow/calf tags are specific to the season on the tag. Calf tags span the seasons in the issuing unit. Check the conditions on your tag.",
      );
    if (r.source === "bear" && ["82A", "83", "84"].includes(r.zone))
      rule.requirements.push("There is no fall bear season on the Bruce Peninsula.");
    return rule;
  });
  for (const [source, names, zone, residency] of omissions)
    for (const name of names.split("|")) {
      const id = name.toLowerCase().replace(/[^a-z]+/g, "-") + (residency ? "-" + residency : "");
      rules.push(closed("none-" + id, source, name, zone, residency));
    }
  rules.push(
    closed("crane-north", "migratory", "Sandhill Crane", "1D,25,26", undefined, "Northern"),
    closed("king-rail", "migratory", "King Rail", "1-95"),
    closed("yellow-rail", "migratory", "Yellow Rail", "1-95"),
    closed("caribou", "hunt-pdf", "Woodland Caribou", "1-95"),
  );
  assert.equal(new Set(rules.map((r) => r.id)).size, rules.length);
  const validDay = (value) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value).toISOString().slice(0, 10) === value;
  for (const r of rules) {
    const federal = r.kind === "bird";
    assert(
      base.units.some((u) => matches(r.zone, u)),
      "Unknown unit in " + r.id,
    );
    if (r.mode === "open" || r.mode === "restricted")
      assert(r.windows.length && r.methods.length, "Missing period or method in " + r.id);
    for (const [a, b] of r.windows) {
      assert(
        validDay(a) &&
          validDay(b) &&
          a <= b &&
          a >= (federal ? base.federalFrom : base.from) &&
          b <= (federal ? base.federalThrough : base.through),
        "Invalid season " + r.id,
      );
    }
  }
  const species = new Set(rules.map((r) => r.species));
  const reference = new Map(rules.map((r) => [r.species, r.source]));
  for (const name of species) {
    const rows = rules.filter((r) => r.species === name);
    for (const who of ["resident", "visitor"]) {
      const applicable = rows.filter((r) => !r.resident || r.resident === who);
      for (const code of base.units) {
        const found = applicable.filter((r) => matches(r.zone, code));
        if (code === "51" && reference.get(name) === "migratory") continue;
        assert(found.length, [name, who, code, "missing"].join(" "));
        if (found.some((r) => r.mode === "closed" && !r.district))
          assert(
            found.every((r) => r.mode === "closed"),
            [name, who, code, "overlap"].join(" "),
          );
      }
    }
  }
  // Tentative dates are separate records, never windows on a confirmed
  // rule. The currently posted 2026 planning tables have been superseded.
  const notes = {
    ...base.notes,
    54: [
      "The bows-only deer season excludes land inside Algonquin Provincial Park. Confirm park boundaries.",
    ],
    65: [
      "The 2026 moose hunt requires written landowner permission and the correct tag or partner permit. The partner permit requirement ends January 1, 2027. Check the next guide for new seasons.",
    ],
  };
  return { ...base, notes, rules, tentative: [] };
}

export function huntingSources(sources) {
  return [
    ...sources.filter(
      (s) =>
        !["fishing", "trapping", "map:fmz", "map:access"].includes(s.scope) && !s.scope.startsWith("fmz:"),
    ),
    {
      id: "hunt-general",
      title: "Ontario hunting hours and firearm restrictions",
      scope: "hunting",
      url: "https://www.ontario.ca/document/ontario-hunting-regulations-summary/general-regulations",
    },
    {
      id: "hunt-sunday",
      title: "Sunday gun hunting by municipality",
      scope: "sunday",
      url: "https://www.ontario.ca/page/sunday-gun-hunting",
    },
    {
      id: "hunt-tentative",
      title: "Tentative deer and moose dates",
      scope: "planning",
      url: "https://www.ontario.ca/page/tentative-dates-deer-and-moose-hunting-seasons",
    },
  ];
}

export function huntingAuthorities(records) {
  return records.map((a) => ({
    ...a,
    research: { ...a.research, screened: a.research?.screened?.filter((s) => s === "hunting") },
    rules: a.rules.filter((r) => ["both", "hunting"].includes(r.activity)),
  }));
}
