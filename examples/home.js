// Household: a pantry sorted by aisle, a collection kept in step with an app's CSV export,
// and chores that refill each week.
export default {
  timezone: "America/Chicago",
  jobs: [
    { name: "pantry-aisles", recipe: "auto-categorize", every: "1h",
      options: { database: "env:PANTRY_DB", target: "Aisle", rules: {
        Produce: ["apple", "banana", "lettuce", "onion", "tomato", "lemon"], Dairy: ["milk", "cheese", "yogurt", "butter", "eggs"],
        Bakery: ["bread", "bagel", "tortilla"], Pantry: ["rice", "pasta", "beans", "flour", "oil", "/canned?/"], Frozen: ["frozen", "ice cream"] } } },
    { name: "collection", recipe: "csv-to-notion", at: "06:00",
      options: { url: "${COLLECTION_CSV_URL}", database: "env:COLLECTION_DB", key: { column: "Id", property: "Item ID" },
        map: { Name: "Name", Quantity: "Quantity", Location: "Location" }, fillOnly: ["Location"], missing: { property: "Status", value: "Gone" }, minRows: 5 } },
    { name: "chores", recipe: "template-planner", at: "20:00", days: ["sun"],
      options: { database: "env:CHORES_DB", defaults: { Status: "To do" }, week: [
        { day: "mon", title: "Take out recycling" }, { day: "wed", title: "Water plants" }, { day: "sat", title: "Clean bathroom" }] } },
    { name: "chore-tasks", recipe: "notion-todoist", every: "15m",
      options: { database: "env:CHORES_DB", project: "Home", statuses: { open: ["To do"], done: "Done", skipped: "Skipped" } } },
  ],
};
