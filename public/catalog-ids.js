// Original public listings attest the dedicated preview and its catalog organization.
export const originalCatalogIds = Object.freeze({
  record: '0fb8fd4f-2385-4889-80b1-5d555bc89ed6',
  press: 'c1901c74-9f7e-40f0-b73d-23c1e775930c',
  film: 'f66b9fde-a2a5-470c-8f53-c2879b0faed6',
  paper: '875bf85d-431c-42af-9ef2-881ff4b19378',
});

// The preview seed records IDs returned for later listings here.
const appendedCatalogIds = {
  "clay": "094739f8-21db-4838-8972-2ab8fa4e4b5d",
  "supper": "aaf8bde1-781f-4733-b481-eecb71a24248",
  "stars": "25b67452-60ba-4a46-abf8-94bfc9c0d5f6",
  "dance": "a8191573-31da-41fc-a96c-0a1b9b80c24a"
};
export const catalogIds = Object.freeze({ ...originalCatalogIds, ...appendedCatalogIds });
