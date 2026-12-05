// Written by the deploy seed: poster art keyed to the deployed event ids.
export const originalCatalogIds = Object.freeze({
  "record": "5d73b96c-b3a8-476b-a9a5-968277ec051c",
  "press": "aea8ea4a-00a1-4288-a346-88a0da5e6da5",
  "film": "36dbfc84-2414-49f4-963a-efdaf1575ffc",
  "paper": "87d39fe8-276a-4fc3-829f-afea85a4a1eb"
});

const appendedCatalogIds = {
  "clay": "6e016fdc-a6b0-4cf9-8e2d-c5a39d4f87b4",
  "supper": "3e822e54-a261-49ee-bbd7-281a2ee98f8a",
  "stars": "a7b9544d-b5c6-465f-bf31-69ec82cd8d7d",
  "dance": "1c11c13f-2824-4e5d-b9de-d40ed210258e"
};
export const catalogIds = Object.freeze({ ...originalCatalogIds, ...appendedCatalogIds });
