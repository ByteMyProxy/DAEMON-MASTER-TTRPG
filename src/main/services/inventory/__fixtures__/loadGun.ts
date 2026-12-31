// #522: buys rounds for an owned gun and reloads it, so a test can shoot it. Outside a fight; the money is the character's.
import { SYN_AMMO } from '../../../../shared/data/__fixtures__/syntheticCatalog.js';
import type { InventoryService } from '../InventoryService.js';

export function loadGun(inventory: InventoryService, characterId: string, weaponId: string, lots = 1): void {
  const { items } = inventory.checkout(characterId, [{ itemKey: `ammunition:${SYN_AMMO.name.toLowerCase()}`, quantity: lots, ammoType: 'heavy_pistol' }] as never, 'street');
  inventory.reloadWeapon(characterId, weaponId, items[0].id);
}
