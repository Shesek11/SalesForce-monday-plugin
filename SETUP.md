# Live Data Grid — Setup & Deployment Guide

## Prerequisites
- Salesforce org (Developer Edition, Sandbox, or Scratch Org)
- Salesforce CLI (`sf`) installed — [install guide](https://developer.salesforce.com/tools/salesforcecli)
- VS Code with Salesforce Extension Pack (recommended)

---

## Step 1: Enable Change Data Capture for Opportunity

This is the critical Salesforce configuration that powers real-time sync.

1. Go to **Setup** → search for **Change Data Capture**
2. Click **Change Data Capture** under Integrations
3. In the **Available Entities** list, find **Opportunity**
4. Select it and click the **right arrow (→)** to move it to **Selected Entities**
5. Click **Save**

> Without this step, the EmpApi subscription will receive no events and the grid won't sync in real time.

---

## Step 2: Deploy to Your Org

### Option A: Deploy via SF CLI (recommended)

```bash
# Authenticate to your org (opens browser login)
sf org login web --alias my-org

# Deploy the source
sf project deploy start --target-org my-org
```

### Option B: Deploy via VS Code
1. Open this project folder in VS Code
2. Right-click the `force-app` folder → **Deploy Source to Org**

---

## Step 3: Add the Component to a Lightning Page

1. Navigate to any Lightning App Page (or create one):
   - **Setup** → **App Builder** → **New** → **App Page**
   - Choose a layout (e.g., "One Region")
   - Name it "Opportunity Grid" or similar
2. In the Lightning App Builder, find **Live Data Grid** in the left component panel (under Custom)
3. Drag it onto the page
4. Click **Save** → **Activate** → choose how to make it available (app, home page, etc.)

### Alternative: Create a Custom Tab
1. **Setup** → **Tabs** → **Lightning Component Tabs** → **New**
2. Select **c:liveDataGrid**
3. Give it a label and icon
4. Add the tab to your app navigation

---

## Step 4: Test Real-Time Sync

1. Open the grid in **two separate browser windows** (or two different users)
2. In Window A, click a cell (e.g., Amount) and change the value → press Enter or click away
3. In Window B, watch the row flash green as the value updates in real time
4. Also test: edit an Opportunity from a standard record page — the grid should update within seconds

---

## Architecture Overview

```
┌──────────────────────────────────────────────────┐
│                  LWC: liveDataGrid                │
│                                                    │
│  ┌─────────────┐    ┌───────────────────────────┐ │
│  │ Custom HTML  │    │   lightning/empApi         │ │
│  │ Table + Edit │    │   (CDC Subscription)       │ │
│  └──────┬──────┘    └──────────┬────────────────┘ │
│         │                      │                   │
│         │ save                 │ event received     │
│         ▼                      ▼                   │
│  ┌─────────────┐    ┌───────────────────────────┐ │
│  │ Apex:       │    │ Re-fetch record via Apex   │ │
│  │ updateField │    │ getOpportunityById         │ │
│  └──────┬──────┘    └──────────┬────────────────┘ │
│         │                      │                   │
│         ▼                      ▼                   │
│    Salesforce DB ◄─── CDC Event Published          │
│                        automatically               │
└──────────────────────────────────────────────────┘
```

### Key Design Decisions

1. **Custom HTML table over `lightning-datatable`**: Gives full control over cell-level edit/save and per-row flash animations. Datatable's `draftValues` pattern doesn't support instant save well.

2. **Optimistic updates**: The UI updates immediately on edit. If the server save fails, we revert the cell.

3. **CDC echo suppression**: When this client saves a record, the CDC event for that same write is suppressed (via `_recentlySavedIds`) to avoid flashing the row the user just edited.

4. **Re-fetch on CDC**: Instead of patching individual fields from the CDC payload (which may be partial), we re-fetch the full record via `getOpportunityById`. This ensures data integrity at the cost of one extra SOQL query per CDC event.

---

## Customization

### Different Object
To use a different object (e.g., `Account` or a custom object `Project__c`):

1. **Apex**: Change the SOQL queries in `OpportunityGridController` to target your object
2. **LWC HTML**: Update the column headers and `data-field` attributes
3. **LWC JS**: Update `GRID_FIELDS`, `_buildRow()`, and the picklist options
4. **CDC Channel**: Change `CDC_CHANNEL` to `/data/YourObjectChangeEvent` (e.g., `/data/AccountChangeEvent` or `/data/Project__ChangeEvent`)
5. **Setup**: Enable CDC for the new object (Step 1 above)

### Dynamic Picklist Values
Replace the hardcoded `stageOptions` getter with the `@wire(getPicklistValues)` adapter:

```js
import { getPicklistValues } from 'lightning/uiObjectInfoApi';
import STAGE_FIELD from '@salesforce/schema/Opportunity.StageName';

@wire(getPicklistValues, { recordTypeId: '012000000000000AAA', fieldApiName: STAGE_FIELD })
wiredPicklist({ data }) {
    if (data) {
        this.stageOptions = data.values.map(v => ({ label: v.label, value: v.value }));
    }
}
```

---

## Limits & Considerations

| Concern | Detail |
|---------|--------|
| **CDC Delivery** | CDC events are delivered within ~seconds. Not sub-100ms. |
| **Concurrent Edits** | Last write wins. No conflict resolution in this POC. |
| **Row Limit** | Capped at 200 rows (SOQL LIMIT). For larger datasets, add pagination. |
| **EmpApi Limits** | Max 2,000 concurrent CometD clients per org. |
| **Field Security** | Apex uses `with sharing` and explicit FLS checks. |
