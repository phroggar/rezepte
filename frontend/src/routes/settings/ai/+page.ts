import { requirePage } from '#lib/settings/pages.js';
import type { PageLoad } from './$types';

// The owner's page alone, like mail: the models and their keys are
// instance-wide, and the API refuses everyone else anyway.
export const load: PageLoad = ({ parent }) => requirePage('ai', parent);
