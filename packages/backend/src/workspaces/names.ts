/**
 * Workspace names: a list of trees, birds and minerals. Each is lowercase
 * ASCII, so it works unchanged as a folder name and in a branch name.
 */
export const WORKSPACE_NAMES = [
  // Trees
  'alder',
  'almond',
  'apple',
  'ash',
  'aspen',
  'balsa',
  'banyan',
  'baobab',
  'bay',
  'beech',
  'birch',
  'boxwood',
  'cedar',
  'cherry',
  'chestnut',
  'cypress',
  'elder',
  'elm',
  'eucalyptus',
  'fig',
  'fir',
  'ginkgo',
  'hawthorn',
  'hazel',
  'hemlock',
  'hickory',
  'holly',
  'hornbeam',
  'juniper',
  'larch',
  'laurel',
  'lime',
  'linden',
  'magnolia',
  'mahogany',
  'maple',
  'mulberry',
  'myrtle',
  'oak',
  'olive',
  'palm',
  'pear',
  'pine',
  'plane',
  'plum',
  'poplar',
  'quince',
  'redwood',
  'rowan',
  'sequoia',
  'spruce',
  'sumac',
  'sycamore',
  'tamarind',
  'teak',
  'walnut',
  'willow',
  'yew',
  // Birds
  'albatross',
  'avocet',
  'bittern',
  'bunting',
  'buzzard',
  'chaffinch',
  'condor',
  'cormorant',
  'crane',
  'curlew',
  'dipper',
  'dunlin',
  'egret',
  'falcon',
  'finch',
  'flamingo',
  'gannet',
  'godwit',
  'goldcrest',
  'goshawk',
  'grebe',
  'heron',
  'hoopoe',
  'ibis',
  'jackdaw',
  'jay',
  'kestrel',
  'kingfisher',
  'kite',
  'lapwing',
  'lark',
  'linnet',
  'magpie',
  'mallard',
  'martin',
  'merlin',
  'nightjar',
  'nuthatch',
  'oriole',
  'osprey',
  'owl',
  'pelican',
  'peregrine',
  'petrel',
  'pipit',
  'plover',
  'puffin',
  'quail',
  'raven',
  'redstart',
  'robin',
  'rook',
  'sanderling',
  'shrike',
  'siskin',
  'skylark',
  'sparrow',
  'starling',
  'stork',
  'swallow',
  'swift',
  'tern',
  'thrush',
  'toucan',
  'warbler',
  'waxwing',
  'wigeon',
  'woodpecker',
  'wren',
  // Minerals and stones
  'agate',
  'amber',
  'amethyst',
  'basalt',
  'beryl',
  'calcite',
  'chalk',
  'cinnabar',
  'citrine',
  'cobalt',
  'coral',
  'feldspar',
  'flint',
  'garnet',
  'granite',
  'graphite',
  'gypsum',
  'jade',
  'jasper',
  'jet',
  'marble',
  'mica',
  'obsidian',
  'onyx',
  'opal',
  'pumice',
  'pyrite',
  'quartz',
  'ruby',
  'sapphire',
  'shale',
  'slate',
  'topaz',
  'tourmaline',
  'turquoise',
  'zircon',
] as const

/**
 * Candidate names in random order, skipping `taken`. When every word is taken, numbered
 * variants (`oak-2`, `oak-3`…) follow, so there is always a candidate.
 */
export function* nameCandidates(
  taken: ReadonlySet<string>,
  random: () => number = Math.random,
): Generator<string> {
  const shuffled = [...WORKSPACE_NAMES]
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[shuffled[i], shuffled[j]] = [
      shuffled[j] as (typeof shuffled)[number],
      shuffled[i] as (typeof shuffled)[number],
    ]
  }
  for (const name of shuffled) if (!taken.has(name)) yield name
  for (let n = 2; ; n++) {
    for (const name of shuffled) {
      const numbered = `${name}-${n}`
      if (!taken.has(numbered)) yield numbered
    }
  }
}

const WORDS: ReadonlySet<string> = new Set(WORKSPACE_NAMES)

/**
 * What the app calls a workspace: the name the user gave it, if they did. Otherwise one with a
 * generated name goes by its branch, without any prefix, so that it follows the branch when
 * that's renamed; a name someone chose (a plugin's ticket key, say) is kept. `name` itself
 * stays the folder's.
 */
export function shownName({
  name,
  title,
  branch,
}: {
  name: string
  title?: string | null
  branch: string
}): string {
  if (title) return title
  if (!WORDS.has(name.replace(/-\d+$/, ''))) return name
  return branch.slice(branch.lastIndexOf('/') + 1)
}
