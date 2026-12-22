/// <reference types="vite/client" />
/** True only in the build for the separate test site (npm run build:test). Admin features on trial are shown there only. */
export const TEST_PAGE = import.meta.env.MODE === 'test';
