/**
 * "New assessment": take every preselected Guardentra pack out of the selection, so only what
 * the test adds afterwards is sent. Returns how many packs were cleared.
 */
export async function clearChosenPacks(page) {
  await page.getByRole('button', { name: 'All', exact: true }).click();
  const chosen = page.locator('[data-testid="wizard-pack"][aria-pressed="true"]');
  let cleared = 0;
  // Bounded: there are fewer packs than this, and each click takes one out.
  for (; cleared < 30 && (await chosen.count()) > 0; cleared += 1) {
    await chosen.first().click();
  }
  if ((await chosen.count()) > 0) throw new Error('The preselected packs could not be cleared.');
  return cleared;
}
