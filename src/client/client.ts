import { TabManager, WorldApplication, QuadTreeApplication, TerrainApplication, BiomeApplication, NoiseApplication } from './tabs';

// Create tab manager
const tabManager = new TabManager();

// Register applications
tabManager.register('terrain', 'Terrain', new TerrainApplication());
tabManager.register('world', 'World', new WorldApplication());
tabManager.register('quadtree', 'QuadTree', new QuadTreeApplication());
tabManager.register('biome', 'Biome', new BiomeApplication());
tabManager.register('noise', 'Noise', new NoiseApplication());
