/** #592: the shape of the Nomad tables with invented names and texts: four bands and nineteen upgrades under eight headings. */
const upgrades = (...rows: [number, string, string][]): string[] => ['| Rank Required | Upgrade |', '|---|---|', ...rows.map(([rank, name, text]) => `| ${rank} | ${name} : [EXAMPLE] ${text} |`)];

export const POOL = ['| Rank | Family Vehicle |', '|---|---|', '| 1 to 3 | Barrow, Tin Bike |', '| 4 to 5 | Raft |', '| 6 to 9 | Kite, Big Raft, |', '| 10 to 10 | Moon Yacht |'];
export const PRICE_LINE = '[EXAMPLE] Hard to find on the open market, at Premium for those attainable at Moto Rank 1, and at Expensive for those not attainable at Rank 1.';
/** Each table with the heading before it, as oddly capitalised as the book's. */
export const UPGRADES: readonly (readonly [string, string[]])[] = [
  ['## ▶ All vehiCles', upgrades(
    [3, 'Brass Plate', 'Shiny.'], [1, 'Curtains', 'If upgraded a second time, they are velvet.'], [1, 'Kettle', 'Tea.'], [1, 'Bell', 'Each additional upgrade adds a bell.'],
    [1, 'Water Cannon', 'Wet. Multiple upgrades can be installed.'], [1, 'Bubble Cannon', 'Foamy. Multiple upgrades can be installed.'],
    [1, 'Bench', 'Wood. This upgrade can be taken multiple times for all vehicles except Bikes, and Jetskis.'], [3, 'Padlock', 'Heavy.'],
    [1, 'Drawer', 'Deep. This upgrade can be taken multiple times with all vehicles except: Gyrocopters.'],
  )],
  ['## ▶ All vehiCles Except bikes, Jetskis', upgrades(
    [1, 'Beam', 'Strong. Others need it as a prerequisite.'], [3, 'Crane', 'Tall. Multiple upgrades can be installed. Requires Beam .'],
    [3, 'Carousel', 'Round. Multiple upgrades can only be installed on Cabin Cruisers, and Groundcars that already have the Bunk Beds Upgrade installed. Requires Beam .'],
  )],
  ['## ▶ All Land AnD seA vehiCles', upgrades([1, 'Broom', 'Sweeps. Multiple upgrades can be installed.'])],
  ['## ▶ All Land vehiCles', upgrades([3, 'Floats', 'Swims.'], [7, 'Balloon', 'Flies.'])],
  ['## ▶ All Land AnD seA vehiCles Except bikes AnD Jetskies', upgrades([1, 'Snow Shovel', 'Cold.'])],
  ['## ▶ All bikes', upgrades([3, 'Side Mirror', 'Round.'])],
  ['## ▶ All Groundcards', upgrades([1, 'Oil Can', 'Slick. Multiple upgrades increase the oil.'])],
  ['## ▶ Aerozep, Av-4, CAbin CRuiseR, Groundcars, yACht', upgrades([1, 'Bunk Beds', 'Soft. Requires a Beam on Barrow and Tin Car.'])],
];
export const NOMAD = ['## ▶ FAmily motoRPool', '', ...POOL, '', PRICE_LINE, '', ...UPGRADES.flatMap(([heading, table], i) => [heading, '', ...(i === 1 ? ['## Page 7', ''] : []), ...table, ''])];
