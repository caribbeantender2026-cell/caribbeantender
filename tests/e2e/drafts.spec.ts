// A business that left a tender unpublished is taken back to it when it next logs in (Tevin, 24 Nov 2026:
// a business saved a draft, left, and never published it).
import { expect, test } from '@playwright/test';
import { requiredAnswers, type FormField } from '../formAnswers.ts';
import { createAccount } from '../rls/target.ts';
import { signIn, skipTour } from './session.ts';

test('Logging in with an unpublished draft opens that draft, with what is left to do', async ({ browser }) => {
  const business = await createAccount('e2e-draft-business', 'business');
  const created = await business.client
    .from('tenders')
    .insert({ business_id: business.userId, title: 'Office furniture', description: 'Twenty desks', closes_at: new Date(Date.now() + 7 * 86_400_000).toISOString() })
    .select('id')
    .single();
  expect(created.error).toBeNull();

  const page = await signIn(browser, business);
  await expect(page).toHaveURL(new RegExp(`/business/tenders/${created.data?.id}/edit$`));
  await expect(page.getByRole('heading', { name: 'Not published yet' })).toBeVisible();
});

// Allied Block, 2 Dec 2026: they filled in the Tender Creation Form from the Forms page, so it was never
// attached to their draft, and pressed Publish on the tender's page twice, getting only a database refusal.
test('A Tender Creation Form saved on the Forms page fills in the draft, which then publishes', async ({ browser }) => {
  const business = await createAccount('e2e-loose-form-business', 'business');
  const definition = await business.client.from('form_definitions').select('version, schema').eq('key', 'business-requirements').eq('is_active', true).order('version', { ascending: false }).limit(1).single();
  expect(definition.error).toBeNull();
  const fields = (definition.data?.schema as { fields?: FormField[] } | null)?.fields ?? [];
  const looseForm = await business.client.from('form_submissions').insert({ owner_id: business.userId, form_key: 'business-requirements', form_version: definition.data?.version ?? 0, data: requiredAnswers(fields) });
  expect(looseForm.error).toBeNull();
  const category = await business.client.from('categories').select('id').limit(1).single();
  const created = await business.client
    .from('tenders')
    .insert({ business_id: business.userId, title: 'Gallon paint', description: 'Twelve gallons', category_id: category.data?.id, closes_at: new Date(Date.now() + 7 * 86_400_000).toISOString() })
    .select('id')
    .single();
  expect(created.error).toBeNull();
  const tenderId = created.data?.id ?? '';

  const page = await signIn(browser, business);
  await skipTour(page);
  // The tender's own page sends a draft to its checklist instead of offering a Publish that can only fail.
  await page.goto(`/business/tenders/${tenderId}`);
  await expect(page.getByRole('button', { name: 'Publish', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Finish and publish' }).click();
  await expect(page.getByText(/^Not filled in yet\./)).toBeVisible();

  await page.getByRole('link', { name: 'Fill in online' }).click();
  await expect(page.getByText(/^Filled in from the Tender Creation Form you saved/)).toBeVisible();
  await page.getByRole('button', { name: 'Save and attach to the draft' }).click();
  await expect(page.getByText(/^Complete\./)).toBeVisible();
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(new RegExp(`/business/tenders/${tenderId}$`));
  await expect(page.getByText('Open', { exact: true })).toBeVisible();
});

test('The Forms page sends the Tender Creation Form to the draft tender instead of filling it in there', async ({ browser }) => {
  const business = await createAccount('e2e-forms-page-business', 'business');
  const page = await signIn(browser, business);
  await skipTour(page);
  await page.goto('/forms');
  const tenderCreationForm = page.getByRole('listitem').filter({ hasText: 'Tender Creation Form' });
  await expect(tenderCreationForm.getByText('Fill it in from your draft tender')).toBeVisible();
  await expect(tenderCreationForm.getByRole('link', { name: 'Fill in online' })).toHaveCount(0);
  // A copy saved there before this change still says it isn't attached when opened.
  await page.goto('/forms/business-requirements');
  await expect(page.getByText(/^This copy isn't attached to a tender\./)).toBeVisible();
});

test('Logging in with no unpublished draft opens My tenders as before', async ({ browser }) => {
  const business = await createAccount('e2e-no-draft-business', 'business');
  const page = await signIn(browser, business);
  await expect(page).toHaveURL(/\/business$/);
});
