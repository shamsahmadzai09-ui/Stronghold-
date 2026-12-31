// All balance tables, world constants and faction presets for Citadels of the Levant.

export const TILE = 4;               // metres per map tile
export const CLASSIC_TILES = 400;    // Stronghold Crusader largest skirmish map reference (400x400)

export const MAP_SIZES = {
  large: { n: 512, label: 'Large Realm', desc: '512 × 512 tiles', area: '2.05 km across' },
  vast: { n: 640, label: 'Vast Realm', desc: '640 × 640 tiles', area: '2.56 km across' },
  colossal: { n: 768, label: 'Colossal Realm', desc: '768 × 768 tiles', area: '3.07 km across' },
};

export const DIFFICULTIES = {
  squire: { label: 'Squire', desc: 'Forgiving economy and slower rival armies. Best for learning the land.', aiIncome: 0.72, aiWave: 0.72, firstSiege: 560, startGold: 900 },
  knight: { label: 'Knight', desc: 'Balanced rival lords with steady raids and armoured sieges.', aiIncome: 1.0, aiWave: 1.0, firstSiege: 430, startGold: 700 },
  warlord: { label: 'Warlord', desc: 'Aggressive lords, richer war chests and relentless combined assaults.', aiIncome: 1.38, aiWave: 1.32, firstSiege: 310, startGold: 520 },
};

export const FACTIONS = [
  { id: 0, name: 'Your Lordship', title: 'Lord of the Vale', color: '#2f6bd8', colorHex: 0x2f6bd8, darkHex: 0x1b3f87, personality: 'player' },
  { id: 1, name: 'Lord Veyr', title: 'The Iron Wolf', color: '#c8352b', colorHex: 0xc8352b, darkHex: 0x7e1c16, personality: 'knight',
    blurb: 'Heavy swordsmen and knights behind stout curtain walls. Breaks gates with rams.' },
  { id: 2, name: 'Emir Rashid', title: 'The Desert Falcon', color: '#1d9c8a', colorHex: 0x1d9c8a, darkHex: 0x11594f, personality: 'cavalry',
    blurb: 'Swift horse archers from the central oasis. Raids outer farms and outruns infantry.' },
  { id: 3, name: 'Duke Corvin', title: 'The Bastion', color: '#8a4fc0', colorHex: 0x8a4fc0, darkHex: 0x4e2773, personality: 'crossbow',
    blurb: 'Towering keeps lined with crossbowmen. Slow to march, murderous to assault.' },
  { id: 4, name: 'Count Mirek', title: 'The Jackal', color: '#d96b27', colorHex: 0xd96b27, darkHex: 0x863b0f, personality: 'raider',
    blurb: 'Sends early packs of archers and spearmen to bleed your economy before the siege.' },
  { id: 5, name: 'Bandit Clans', title: 'Lawless Raiders', color: '#565048', colorHex: 0x565048, darkHex: 0x2c2823, personality: 'bandit' },
];

export const RESOURCES = [
  { key: 'wood', label: 'Timber', icon: 'wood' },
  { key: 'stone', label: 'Stone', icon: 'stone' },
  { key: 'iron', label: 'Iron', icon: 'iron' },
  { key: 'food', label: 'Food', icon: 'food' },
  { key: 'gold', label: 'Gold', icon: 'gold' },
  { key: 'bow', label: 'Bows', icon: 'bow' },
  { key: 'crossbow', label: 'Crossbows', icon: 'crossbow' },
  { key: 'sword', label: 'Swords', icon: 'sword' },
  { key: 'armor', label: 'Armour', icon: 'armor' },
];

export const RATIONS = [
  { label: 'None', mult: 0, pop: -18 },
  { label: 'Half', mult: 0.55, pop: -7 },
  { label: 'Normal', mult: 1.0, pop: 2 },
  { label: 'Extra', mult: 1.4, pop: 6 },
  { label: 'Double', mult: 1.95, pop: 12 },
];

export const TAXES = [
  { label: 'No tax', perPeasant: 0, pop: 0 },
  { label: 'Low tax', perPeasant: 0.14, pop: -3 },
  { label: 'High tax', perPeasant: 0.30, pop: -8 },
  { label: 'Cruel tax', perPeasant: 0.50, pop: -14 },
];

// Footprints are in tiles; w along x, d along z before rotation (rot = 0 or 1 for non-square).
export const BUILDINGS = {
  keep: {
    name: 'Lord’s Keep', icon: 'keep', w: 7, d: 7, hp: 6500, height: 18, cost: {}, cat: 'castle', unique: true,
    desc: 'Heart of your realm. If your lord falls, the realm falls. Provides housing for 14 peasants.', housing: 14, noBuild: true,
  },
  wall: {
    name: 'Stone Wall', icon: 'wall', w: 1, d: 1, hp: 850, height: 7, cost: { stone: 1 }, cat: 'castle',
    desc: 'Drag to raise curtain walls. Right-click walls with archers selected to garrison them. Shift-drag fills a rectangle.', hotkey: 'Z',
  },
  gate: {
    name: 'Gatehouse', icon: 'gate', w: 3, d: 1, hp: 2400, height: 11, cost: { stone: 12, wood: 10 }, cat: 'castle', rotatable: true,
    desc: 'Lets your troops pass through walls while barring enemies. R rotates orientation.',
  },
  tower: {
    name: 'Watchtower', icon: 'tower', w: 3, d: 3, hp: 3900, height: 14, cost: { stone: 22 }, cat: 'castle', garrison: 14,
    desc: 'Tall stone tower. Garrison up to 14 archers or crossbowmen on top for extra range and protection.',
  },
  hovel: {
    name: 'Hovel', icon: 'hovel', w: 3, d: 3, hp: 450, height: 7, cost: { wood: 10 }, cat: 'castle', housing: 12,
    desc: 'Houses 12 more peasants. Population only grows when popularity is at least 50.',
  },
  barracks: {
    name: 'Barracks', icon: 'barracks', w: 5, d: 4, hp: 1600, height: 9, cost: { wood: 25, gold: 60 }, cat: 'castle',
    desc: 'Trains archers, crossbowmen, spearmen and swordsmen from idle peasants. Select to set rally flag with right-click.',
  },
  stable: {
    name: 'Stables', icon: 'stable', w: 5, d: 4, hp: 1500, height: 8, cost: { wood: 25, gold: 80 }, cat: 'castle',
    desc: 'Breeds warhorses. Unlocks Mounted Archers and Knights in the Troops panel.',
  },
  siege: {
    name: 'Siege Workshop', icon: 'siege', w: 5, d: 5, hp: 1700, height: 9, cost: { wood: 30, gold: 100 }, cat: 'castle',
    desc: 'Builds Battering Rams and Catapults for storming rival fortresses.',
  },
  stockpile: {
    name: 'Stockpile', icon: 'stockpile', w: 4, d: 4, hp: 500, height: 3, cost: { wood: 4 }, cat: 'industry',
    desc: 'Stores timber, stone and iron. Place forward stockpiles near quarries to shorten workers’ walks.',
  },
  granary: {
    name: 'Granary', icon: 'granary', w: 4, d: 4, hp: 600, height: 8, cost: { wood: 15 }, cat: 'industry',
    desc: 'Stores food for your people. Rations and food reserves drive popularity.',
  },
  woodcutter: {
    name: 'Woodcutter’s Hut', icon: 'woodcutter', w: 2, d: 2, hp: 420, height: 5.5, cost: { wood: 3 }, cat: 'industry', workers: 2,
    desc: 'Employs 2 woodcutters who fell nearby trees and haul timber to the nearest stockpile. Works best beside forests.',
  },
  quarry: {
    name: 'Stone Quarry', icon: 'quarry', w: 4, d: 4, hp: 900, height: 6, cost: { wood: 12 }, cat: 'industry', workers: 2,
    desc: 'Place directly on pale limestone outcrops. 2 masons cut and carry stone blocks.',
  },
  iron: {
    name: 'Iron Mine', icon: 'ironMine', w: 4, d: 4, hp: 900, height: 7, cost: { wood: 15 }, cat: 'industry', workers: 2,
    desc: 'Place on reddish iron ore deposits. 2 miners extract iron for weapons and trade.',
  },
  farm: {
    name: 'Windmill Farm', icon: 'farm', w: 5, d: 5, hp: 480, height: 11, cost: { wood: 10 }, cat: 'food', workers: 1,
    desc: 'Place on green, fertile grassland (oasis shores and meadows). Grows and harvests grain into food.',
  },
  hunter: {
    name: 'Hunter’s Lodge', icon: 'food', w: 3, d: 3, hp: 420, height: 6, cost: { wood: 8 }, cat: 'food', workers: 2,
    desc: '2 hunters stalk deer herds on the plains and bring venison to the granary.',
  },
  market: {
    name: 'Market', icon: 'market', w: 5, d: 4, hp: 800, height: 8, cost: { wood: 20 }, cat: 'industry', market: true,
    desc: 'Opens trade. Buy and sell timber, stone, iron, food and weapons in bundles with gold.',
  },
  well: {
    name: 'Stone Well', icon: 'well', w: 2, d: 2, hp: 550, height: 4, cost: { stone: 8 }, cat: 'industry', wellRadius: 90,
    desc: 'Douses fires within 90m. Essential protection against burning arrows and catapult strikes.',
  },
  fletcher: {
    name: 'Fletcher', icon: 'fletcher', w: 3, d: 3, hp: 500, height: 6.5, cost: { wood: 12 }, cat: 'weapons', workers: 1,
    desc: 'Craftsman fetches 1 timber and fashions 2 bows for your archers.', craft: { input: 'wood', inputAmt: 1, output: 'bow', outputAmt: 2 },
  },
  crossbowyer: {
    name: 'Crossbowyer', icon: 'crossbowyer', w: 3, d: 3, hp: 520, height: 6.5, cost: { wood: 15 }, cat: 'weapons', workers: 1,
    desc: 'Craftsman uses 2 timber to build 1 crossbow for elite crossbowmen.', craft: { input: 'wood', inputAmt: 2, output: 'crossbow', outputAmt: 1 },
  },
  blacksmith: {
    name: 'Blacksmith', icon: 'blacksmith', w: 3, d: 3, hp: 620, height: 7, cost: { wood: 20 }, cat: 'weapons', workers: 1,
    desc: 'Smith forges 1 iron ingot into 1 sword for swordsmen and knights.', craft: { input: 'iron', inputAmt: 1, output: 'sword', outputAmt: 1 },
  },
  armourer: {
    name: 'Armourer', icon: 'armourer', w: 3, d: 3, hp: 620, height: 7, cost: { wood: 20 }, cat: 'weapons', workers: 1,
    desc: 'Armourer beats 1 iron ingot into 1 suit of armour.', craft: { input: 'iron', inputAmt: 1, output: 'armor', outputAmt: 1 },
  },
  camp: {
    name: 'Bandit Camp', icon: 'skull', w: 5, d: 5, hp: 1100, height: 8, cost: {}, cat: 'castle', noBuild: true,
    desc: 'Lawless raiders camp here. Defeat its guards and raze the camp to claim a 350 gold bounty.',
  },
};

export const BUILD_CATEGORIES = [
  { id: 'castle', label: 'Castle', items: ['wall', 'gate', 'tower', 'hovel', 'barracks', 'stable', 'siege'] },
  { id: 'industry', label: 'Industry', items: ['stockpile', 'granary', 'woodcutter', 'quarry', 'iron', 'market', 'well'] },
  { id: 'food', label: 'Food', items: ['farm', 'hunter'] },
  { id: 'weapons', label: 'Weapons', items: ['fletcher', 'crossbowyer', 'blacksmith', 'armourer'] },
  { id: 'troops', label: 'Troops', items: [] },
];

export const UNITS = {
  peasant: { name: 'Peasant', icon: 'peasant', hp: 24, speed: 8.8, range: 1.6, damage: 3, cooldown: 1.4, armor: 0, radius: 0.75, sight: 65 },
  lord: { name: 'Your Lord', icon: 'lord', hp: 1050, speed: 10.5, range: 2.8, damage: 48, cooldown: 1.0, armor: 0.35, radius: 1.0, siege: 2.5, sight: 95 },
  archer: {
    name: 'Archer', icon: 'archer', hp: 48, speed: 9.0, range: 92, damage: 10, cooldown: 1.35, armor: 0, radius: 0.8, sight: 115,
    cost: { gold: 6, bow: 1 }, train: 2.5, requires: 'barracks', ranged: 'arrow', popCost: 1,
    desc: 'Cheap ranged defender. Right-click walls or towers to garrison; gains +35% range on walls.',
  },
  crossbow: {
    name: 'Crossbowman', icon: 'crossbow', hp: 82, speed: 7.8, range: 108, damage: 26, cooldown: 2.7, armor: 0.2, radius: 0.85, sight: 120,
    cost: { gold: 14, crossbow: 1 }, train: 4.5, requires: 'barracks', ranged: 'bolt', pierce: true, popCost: 1,
    desc: 'Armour-piercing bolts, long reach, heavy iron cap. Superb on towers; slower rate of fire.',
  },
  spear: {
    name: 'Spearman', icon: 'spear', hp: 78, speed: 10.0, range: 2.6, damage: 15, cooldown: 1.1, armor: 0.1, radius: 0.85, antiCav: 2.3, sight: 85,
    cost: { gold: 10 }, train: 2.5, requires: 'barracks', popCost: 1,
    desc: 'Inexpensive infantry. Bonus damage against mounted knights and horse archers.',
  },
  sword: {
    name: 'Swordsman', icon: 'sword', hp: 195, speed: 6.6, range: 2.6, damage: 32, cooldown: 1.25, armor: 0.5, radius: 0.95, siege: 3.2, sight: 80,
    cost: { gold: 22, sword: 1, armor: 1 }, train: 6.5, requires: 'barracks', popCost: 1,
    desc: 'Heavily armoured shock infantry. Shrugs off arrows and tears down gates and walls.',
  },
  horse: {
    name: 'Mounted Archer', icon: 'horse', hp: 95, speed: 25, range: 78, damage: 9, cooldown: 1.15, armor: 0.08, radius: 1.2, sight: 130, cavalry: true,
    cost: { gold: 26, bow: 1 }, train: 6, requires: 'stable', ranged: 'arrow', popCost: 1,
    desc: 'Fast desert cavalry that shoots on the move. Perfect for scouting the vast map and raiding farms.',
  },
  knight: {
    name: 'Knight', icon: 'knight', hp: 300, speed: 21, range: 2.8, damage: 44, cooldown: 1.15, armor: 0.55, radius: 1.25, siege: 2.0, sight: 100, cavalry: true,
    cost: { gold: 55, sword: 1, armor: 1 }, train: 9, requires: 'stable', popCost: 1,
    desc: 'Armoured warhorse and lance. Crushes infantry and raids enemy economies swiftly.',
  },
  ram: {
    name: 'Battering Ram', icon: 'ram', hp: 520, speed: 6.0, range: 4.2, damage: 60, cooldown: 2.3, armor: 0.6, radius: 2.2, siege: 6.0, sight: 70, siegeEngine: true, popCost: 3,
    cost: { gold: 25, wood: 10 }, train: 11, requires: 'siege',
    desc: 'Armoured crew with a suspended iron-capped trunk. Massive damage to gates and walls only.',
  },
  catapult: {
    name: 'Catapult', icon: 'catapult', hp: 230, speed: 5.2, range: 175, minRange: 30, damage: 58, cooldown: 6.8, armor: 0.1, radius: 2.1, sight: 135, siegeEngine: true, popCost: 3,
    cost: { gold: 35, wood: 14 }, train: 13, requires: 'siege', ranged: 'stone', splash: 9, siegeDamage: 260,
    desc: 'Hurls boulders over walls at up to 175m. Stones smash masonry, scatter soldiers and start fires.',
  },
};

export const TROOP_TRAIN_ORDER = ['archer', 'crossbow', 'spear', 'sword', 'horse', 'knight', 'ram', 'catapult'];

export const MARKET_GOODS = [
  { key: 'wood', label: 'Timber', icon: 'wood', base: 2.0, step: 10 },
  { key: 'stone', label: 'Stone', icon: 'stone', base: 4.0, step: 10 },
  { key: 'iron', label: 'Iron', icon: 'iron', base: 8.0, step: 5 },
  { key: 'food', label: 'Food', icon: 'food', base: 3.0, step: 20 },
  { key: 'bow', label: 'Bows', icon: 'bow', base: 6.0, step: 5 },
  { key: 'crossbow', label: 'Crossbows', icon: 'crossbow', base: 14.0, step: 5 },
  { key: 'sword', label: 'Swords', icon: 'sword', base: 22.0, step: 5 },
  { key: 'armor', label: 'Armour', icon: 'armor', base: 22.0, step: 5 },
];

export function footprint(def, rot = 0) {
  if (def.rotatable && (rot & 1)) return { w: def.d, d: def.w };
  return { w: def.w, d: def.d };
}

export function canAfford(stock, cost) {
  for (const k in cost) if ((stock[k] || 0) + 1e-6 < cost[k]) return false;
  return true;
}

export function payCost(stock, cost, sign = -1) {
  for (const k in cost) stock[k] = (stock[k] || 0) + sign * cost[k];
}

export function missingCostText(stock, cost) {
  const missing = [];
  for (const k in cost) {
    const need = cost[k];
    const have = stock[k] || 0;
    if (have < need - 1e-6) {
      const label = RESOURCES.find(r => r.key === k)?.label || k;
      missing.push(`${label} (${Math.ceil(need - have)} short)`);
    }
  }
  return missing.length ? `Not enough ${missing.join(', ')}` : '';
}

export function isHostile(fa, fb) {
  if (fa === fb) return false;
  if (fa === 5 && fb === 5) return false;
  return true;
}
