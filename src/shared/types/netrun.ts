import type { TimedPenalty } from '../combat/timedPenalties.js';
// ICE Classification (Cyberpunk Red) — RAG/PDF-verified:
// Anti-Personnel ICE: targets Netrunner's brain/stats (Raven, Wisp, Scorpion, Asp, Skunk, Hellhound, Liche, Kraken, Giant)
// Anti-Program ICE: targets cyberdeck programs (Dragon, Killer, Sabertooth)
/** Every Black ICE type the netrunning engine can run; the single list shared by backend and renderer. */
export const ICE_TYPES = [
  'raven', 'wisp', 'scorpion', 'asp', 'hellhound', 'skunk', 'liche', 'kraken', 'giant',
  'sabertooth', 'killer', 'dragon',
] as const;
export type ICEType = typeof ICE_TYPES[number];

export const ICE_STATUSES = ['active', 'derezzed', 'destroyed', 'bypassed'] as const;
export type ICEStatus = typeof ICE_STATUSES[number];

/** Stable per-node ICE id (#369): `ice-<floor index>-<node index>`, plus `-<n>` when that id is already taken. */
export const ICE_ID_PATTERN = '^ice-[0-9]{1,3}-[0-9]{1,3}(-[0-9]{1,4})?$';
export const ICE_ID_RE = new RegExp(ICE_ID_PATTERN);

/** The Demon of a floor (#576): one at most, so the floor index names it. */
export const DEMON_ID_PATTERN = '^demon-[0-9]{1,3}$';
const DEMON_ID_RE = new RegExp(DEMON_ID_PATTERN);
export const isDemonId = (v: unknown): v is string => typeof v === 'string' && DEMON_ID_RE.test(v);
/** An enemy Netrunner in a run (#579), numbered in the order they came. */
export const RUNNER_ID_PATTERN = '^runner-[0-9]{1,6}$';
const RUNNER_ID_RE = new RegExp(RUNNER_ID_PATTERN);
export const isRunnerId = (v: unknown): v is string => typeof v === 'string' && RUNNER_ID_RE.test(v);
/** What the runner can fight: Black ICE, a Demon or an enemy Netrunner. */
export const isFoeId = (v: unknown): v is string => typeof v === 'string' && (ICE_ID_RE.test(v) || isDemonId(v) || isRunnerId(v));

/** Difficulty Rating of a NET Architecture (Core PDF p.211). The numbers behind it are catalog rows, never constants. */
export const NET_RATINGS = ['basic', 'standard', 'uncommon', 'advanced'] as const;
export type NetRating = typeof NET_RATINGS[number];
/** The rating of an Architecture that was saved without one: the rulebook's starting point (Core PDF p.211). */
export const DEFAULT_NET_RATING: NetRating = 'standard';
export const isNetRating = (v: unknown): v is NetRating => (NET_RATINGS as readonly unknown[]).includes(v);

export type ProgramType = 'booster' | 'defender' | 'attacker' | 'black_ice' | 'anti_program' | 'anti_personnel' | 'hardware';

/** How a Defense works (Core PDF p.213-217): Active ones need somebody to run them, the others work by themselves. */
export const DEFENSE_KINDS = ['active', 'emplaced', 'environmental'] as const;
export type DefenseKind = typeof DEFENSE_KINDS[number];

/** A Defense a Control Node runs (#581). */
export interface Defense {
  id: string;            // `def-<floor index>-<n>`
  name: string;
  kind: DefenseKind;
  counter_dv?: number;   // Electronics/Security Tech to counter it (1-30)
  weapons?: string[];    // what it carries, as its catalog row prints them (#582); without it the server draws them
}

/** A Defense in play: it stands in the building, so its state outlives the run (world-state `defenses`). */
export interface DefenseState extends Omit<Defense, 'weapons'> {
  architecture: string;
  level: string;          // of its Control Node
  run_by?: string;        // the Demon that controls it, read only while no run is active in its Architecture
  run_cn?: number;        // that Demon's Combat Number (#582)
  off?: true;
  countered?: true;       // by a character: an Agent can control it from then on
  triggered?: true;
  destroyed?: true;
  combatant?: { encounter: string; id: string; fielded?: true }; // its row in the combat tracker; `fielded`: the server put it there (#582)
  weapons?: { name: string; ammo?: number }[]; // with the rounds left; they and `hp` outlive the fight
  hp?: number;            // what it has left
  aim?: DefenseAim;       // the GM's word on whom it attacks
  targets?: string[];     // everybody in the area of one that attacks them all: combatant ids, the GM's word (#583)
  on?: { id: string; skip?: true }[]; // who stands on one that hits again at the end of each of their Turns (#584); `skip`: not at the end of this one
  perceived?: true;       // the GM's word for the next hit: its targets saw it and try to cross
  spikes?: true;          // the GM's word: the pit has them
  fight?: string;         // the encounter in which it was set off, for one without a row of its own
  ready?: 'runner' | 'demon' | 'agent' | 'nobody'; // an attack is due from this controller
  said?: string;          // the last thing it did, or what it needs
  acted?: string;         // the Round it last attacked in by itself
}

/** Whom a Defense attacks and how (#582): the app knows no distances and no plans, so the GM says it. */
export interface DefenseAim {
  target?: string;        // combatant id; its name in the GM's context
  area?: DefenseAreaAim[]; // everybody a grenade, rocket or shotgun shell hits (#773): only for its next attack
  dv?: number;            // to hit from where it stands, for a ranged weapon; for a blast the square it aims at
  weapon?: string;
  dodge?: boolean;        // whether the target dodges, for one who can
  interpose?: boolean;    // whether they put their shield in the way instead (#525)
}

/** One in the area, and what they do about it, as the GM says; `id` is their name in the GM's context. */
export interface DefenseAreaAim { id: string; dodge?: boolean; cover_hp?: number; interpose?: boolean }

/** A Defense in play as the player and the GM see it. `counter_dv`, `run_by`, `run_cn`, `aim` and `targets` (names): for the GM only. */
export interface DefenseView extends Omit<DefenseState, 'combatant' | 'weapons' | 'acted' | 'fight' | 'on' | 'perceived' | 'spikes'> {
  controller: 'runner' | 'demon' | 'agent' | 'nobody';
  problem?: string;       // why it does nothing
  can_counter: boolean;
  combatant_id?: string;
  area?: true;            // one attack on everybody in its area
  on?: string[];          // names of those who still stand on it
  weapons?: DefenseWeaponView[];
}

export interface DefenseWeaponView {
  name: string;
  kind?: 'ranged' | 'melee';
  ammo?: number;
  area?: 'shell' | 'blast'; // it hits everybody in an area (#773)
  no_aimed?: true;        // its own text forbids Aimed Shots (#602)
  problem?: string;       // why it cannot attack
}

export type FloorType = 'password' | 'file' | 'control_node' | 'black_ice' | 'demon' | 'empty';

export interface NetFloor {
  level: string;              // alphanumeric: '1', '3a', '3b'
  floor_type: FloorType;
  description?: string;
  ice: ICENode[];
  demon?: DemonNode;          // on a floor of its own (`demon`) or beside a Control Node, as in the book's sample (Core PDF p.434)
  files?: string[];
  controls?: string[];
  defenses?: Defense[];       // a Control Node: the Defenses it runs; `controls` is everything else on it
  dv?: number;                // its own DV (1-30); without one the Architecture's rating decides (`floorDv`)
  password_known?: true;      // file only: the runner knows this Password, so every run finds it open
  data?: string;              // a File: what it is and what it is worth, the GM's until it is identified (<= 300)
  value?: FileValue;          // a File: who would pay for it; `none` for a dummy
  // Run only, so a Jack Out resets them (Core PDF p.199):
  identified?: true;          // Eye-Dee succeeded
  control?: { by: string; check: number; demon?: string }; // who holds a Control Node (`RUNNER`: the character, else a name; `demon`: its id) and the check it takes to wrest it
  operated?: true;            // a Control Node works once per Turn (Core PDF p.200)
  broken?: true;              // a Control Node a Virus keeps from working
  opened?: true;              // run only: this Password no longer blocks the way (Core PDF p.199: a Jack Out resets it)
}

export type FileValue = LootValueTier | 'none';

/** One change a Virus makes. `off`: the floors whose Black ICE and Control Node it disables; anything else is story. */
export interface VirusChange { text: string; off?: string[] }

/** What the GM asks for the Virus the runner wants to leave (Core PDF p.201). */
export interface VirusOffer {
  changes: VirusChange[];
  dv: number;
  cost: number;   // NET Actions, over as many Turns as it takes
  spent: number;
}

/** A Virus in an Architecture: the one thing that outlives the run. `dv` destroys it: the check that made it. */
export interface PlantedVirus {
  id: string; changes: VirusChange[]; dv: number; date: string;
  cloak?: number;   // the Cloak check of the run that left it: the DV to find it (p.200); absent: found without a check
  unsaved?: true;   // run only: not in the Architecture file yet
}

export interface ICENode {
  name: string;
  type: ICEType;
  status: ICEStatus;
  per: number;  // Perception
  spd: number;  // Speed
  atk: number;  // Attack
  def: number;  // Defense
  rez: { current: number; max: number };  // renamed from hp
  effects?: string[];
  id?: string;          // stable per-node id (#369), assigned by NetrunningService.normalizeFloors
  met?: number;         // set once the runner has met it (1, 2, 3... in order): it is in the Initiative Queue (#562)
  pursuing?: boolean;   // source of truth for pursuit (#369); only ever stored as true on an active node in a run state
}

/** A Demon in an Architecture (Core PDF p.213): no PER, SPD, ATK or DEF, but an Interface and NET Actions of its own. */
export interface DemonNode {
  id: string;           // `demon-<floor index>`
  name: string;
  status: 'active' | 'derezzed';
  rez: { current: number; max: number };
  interface: number;
  net_actions: number;
  combat_number: number; // STAT and Skill in one, for the Defenses it runs
  met?: number;         // run only: its place in the Initiative Queue, as for Black ICE
  waits_for?: string;   // the level the runner must reach before it acts against them (Core PDF p.433); it runs its Control Nodes all the same
}

/** An ICE node after normalization: its id is always set. */
export type NormalizedICENode = ICENode & { id: string };

export interface ActiveProgram {
  id?: string;                // names one copy (`p1`, `p2`...); always set once the run is read (#563)
  name: string;
  type: ProgramType;
  active: boolean;            // legacy, never read: `status` says whether it runs
  rez_cost?: number;          // legacy, never read: an Attacker's ATK comes from the catalog (#565)
  rez?: { current: number; max: number } | null;  // Boosters/Defenders track REZ; null for Attackers
  item_id?: string;           // the inventory row of an owned copy: a Destroyed program takes it along (#567)
  slots?: number;             // 1 for programs, 2 for Black ICE, varies for hardware
  status?: 'ready' | 'rezzed' | 'deactivated' | 'derezzed' | 'spent' | 'destroyed';
  used_this_run?: boolean;    // a once-per-Netrun copy that was used (Core PDF p.204)
  used_this_round?: boolean;  // activated, or used to attack, this Round (Core PDF p.202: once per Round and copy)
  // The runner's own Black ICE while it runs (#578, Core PDF p.206), one of the two:
  lies_on?: string;                         // the level of the floor it lies in wait on
  sent?: { target: string; met: number };   // the enemy it hunts and its place in the Initiative Queue
}

/** An enemy Netrunner in the same Architecture (#579). Run only: they leave it when the runner does. */
export interface EnemyRunner {
  id: string;
  name: string;
  interface: number;                            // role rank 1-10
  hp: { current: number; max: number };         // the combatant's own while `combatant` is set
  programs: ActiveProgram[];
  status: 'active' | 'out';                     // `out`: defeated, or left. HP 0 alone is not: they act Mortally Wounded (Core PDF p.187)
  met: number;                                  // the place in the Initiative Queue without an Initiative of their own
  combatant?: { encounter: string; id: string }; // their row in the combat tracker
  acted?: string;                               // the Round they took their Turn in
  hardware?: string[];                          // what is built into their cyberdeck (#580)
  status_effects?: NetStatusEffect[];           // a burning deck, a hold, fewer NET Actions
  timed_penalties?: TimedPenalty[];             // STATs lowered for an hour; the combatant's own while `combatant` is set
}

/** A piece of cyberdeck hardware in a run (#571): never a program, so nothing in the NET can hit it. */
export interface NetHardware {
  name: string;
  slots: number;
  item_id?: string;   // its inventory row
  in_suit?: true;     // held by a worn Bodyweight Suit, so it takes no slot of the deck (Core PDF p.350)
}

export interface NetrunState {
  active: boolean;
  architecture_name?: string;
  difficulty?: NetRating;        // the rating of the Architecture; absent: DEFAULT_NET_RATING
  current_floor: number;
  floor_count: number;           // total number of floors (NOT a floor number)
  terminal_floor_levels: string[]; // the lowest floors, derived (`lowestFloors`): where a Virus can be left
  floors: NetFloor[];
  programs: ActiveProgram[];
  hardware?: NetHardware[];
  saved_programs?: ActiveProgram[]; // in the Backup Drive, each as it was just before it would have been Destroyed (#571)
  interface_skill: number;
  net_actions_remaining: number;
  encounter_log: string[];
  // New fields (added in issue #150)
  brain_damage: number;           // tally over all runs
  brain_damage_before?: number;   // the tally at jack-in, so the dive log can say what this run cost
  netrunners?: EnemyRunner[];
  pursuing_ice: string[];         // derived from node flags: one name per pursuing active node (#369)
  scouted_floors: string[];
  visited_floors: number[];  // array indices of floors the player has physically been on
  net_actions_per_turn: number;
  turn_number: number;
  turn_action?: 'net' | 'meat';   // what this Turn was spent on (Core PDF p.198); absent: still open
  deck?: string;                  // the cyberdeck of the run (its inventory row id, a name without an inventory): another one takes a Meat Action (Core PDF p.198)
  deck_slots?: number;            // its slots; absent when unknown
  runner_id?: string;             // the character row that jacked in: only it loses programs (#566)
  turn_key?: string;              // `<encounter id>:<round>` of the budget, so leaving and re-entering never refills it
  status_effects: NetStatusEffect[]  // active status effects from ICE
  interface_rank: number              // role rank 1-10, determines net_actions_per_turn and ability rolls
  // interface_skill is unused since #652 (kept for stored dives); interface_rank is the role rank every check rolls with
  blind_in_meatspace?: boolean       // no Virtuality Goggles: as good as Unconscious in Meatspace until Jack Out (Core PDF p.198)
  nodes_used?: string[]              // Control Nodes operated this Turn, `<architecture>/<level>`: a new run in the same Turn keeps them
  slide_failed_this_turn?: boolean   // a Slide was tried this Turn, whatever came of it
  cloak_dv?: number;                  // the last Cloak check: the DV for another Netrunner to find what was done here
  virus?: VirusOffer;                 // the one being worked on
  viruses?: PlantedVirus[];           // left in this run; the Architecture file keeps them
  current_dive_log: KeyAction[];      // buffered in-progress dive; finalized to architecture file on jack-out
  current_loot_log: LootEntry[];     // buffered intel/loot for this dive; flushed to DiveLogEntry.loot_log on jack-out
}

export interface NetStatusEffect {
  type: 'cyberdeck_fire' | 'movement_locked' | 'slide_penalty' | 'net_actions_penalty' | 'stat_penalty'
  value: number          // dmg per turn, penalty amount, etc.
  expires_turn?: number  // undefined = condition-cleared (e.g., Hellhound fire)
  source: string         // `<ice id>`, `<runner id>/<program id>` (#579), or a legacy ICE name (#369)
}

export type KeyActionType =
  | 'camera_bypass' | 'file_copy' | 'file_modify' | 'control_triggered'
  | 'virus_planted' | 'cloak_roll' | 'backdoor_created'
  | 'ice_derezzed' | 'ice_bypassed' | 'eye_dee_used' | 'pathfinder_used';

export interface KeyAction {
  type: KeyActionType;
  floor: string;       // level string e.g. '3a'
  turn: number;
  detail: string;      // GM narrative text: "Copied 'Financial Transfer Auth' on Floor 2"
  success: boolean;
  dv?: number;         // only in logs from before #574 (`NetrunState.cloak_dv`)
}

export type LootValueTier = 'street' | 'fixer' | 'corpo' | 'critical';
export type LootEntryType = 'data_file' | 'credentials' | 'program' | 'access_key';

export interface LootEntry {
  turn: number;
  floor: string;
  type: LootEntryType;
  target: string;              // file/node identifier, e.g. "File A", "Kestrel_Ops_Log"
  summary: string;             // ≤400 chars — what's actually in it (intelligence value)
  value_tier: LootValueTier | null;  // null = unknown/unassessed
  hot: boolean;                // corp attribution or active heat risk if sold
}

export interface DiveLogEntry {
  date: string;              // ISO timestamp of jack-out
  turn_count: number;
  outcome: 'safe' | 'unsafe' | 'abandoned';
  brain_damage_taken: number;
  key_actions: KeyAction[];
  loot_log: LootEntry[];     // extracted intelligence / items from this dive
  active_cloak_dv: number | null; // null = uncloaked; number = last Cloak roll DV
  raw_log_tail: string[];    // last 20 encounter_log entries for GM context
}

export interface ArchitectureMeta {
  node_name?: string;       // display label (≤100 chars)
  associated_npc?: string;  // plain NPC name, entity link stripped (≤100 chars)
  location?: string;        // narrative location (≤200 chars)
}

export interface ArchitectureFile {
  meta?: ArchitectureMeta;
  difficulty?: NetRating;    // absent on files from before #573: DEFAULT_NET_RATING
  floors: NetFloor[];
  viruses?: PlantedVirus[];  // gone when the floors are generated or imported anew
  /** #585: bought by this character; it cannot be generated or imported over. */
  owned?: { character_id: string; price: number; portable: boolean };
  dive_logs: DiveLogEntry[];
  player_notes: string;      // markdown, free-form, per-architecture
}

export interface ArchitectureListEntry {
  name: string;             // slug/filename key
  display?: string;         // node_name if set
  associated_npc?: string;
  location?: string;
  difficulty?: NetRating;
  /** The campaign's character bought it (#585). `portable`: its server can be carried. */
  owned?: true;
  portable?: boolean;
  /** For the GM, who decides which Password the runner knows. */
  passwords?: { level: string; known: boolean }[];
  /** For the GM, who brings them into play (#581). */
  defenses?: { id: string; level: string; name: string; kind: DefenseKind }[];
  /** The Cloak of the last run: the DV to find its traces; null: they are found without a check. Absent without a run. */
  cloak_dv?: number | null;
  viruses?: { id: string; changes: string[]; dv: number; cloak_dv: number | null }[];
  dive_count: number;
  last_visit: string | null;
  last_outcome: 'safe' | 'unsafe' | 'abandoned' | null;
}
