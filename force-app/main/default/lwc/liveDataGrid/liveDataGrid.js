import { LightningElement, track, wire } from "lwc";
import { subscribe, unsubscribe, onError, setDebugFlag } from "lightning/empApi";
import { ShowToastEvent } from "lightning/platformShowToastEvent";
import { refreshApex } from "lightning/apex";
import getOpportunities from "@salesforce/apex/OpportunityGridController.getOpportunities";
import updateField from "@salesforce/apex/OpportunityGridController.updateField";
import getOpportunityById from "@salesforce/apex/OpportunityGridController.getOpportunityById";

// CDC channel for Opportunity — requires CDC to be enabled in Setup
const CDC_CHANNEL = "/data/OpportunityChangeEvent";

// Fields we display — used to detect relevant changes in CDC payloads
const GRID_FIELDS = ["Name", "StageName", "Amount", "CloseDate"];

export default class LiveDataGrid extends LightningElement {
    @track rows = [];
    @track error;
    @track isLoading = true;
    @track cdcToastMessage;
    subscription = null;

    // Wired result reference — needed for refreshApex
    _wiredResult;

    // Tracks which cell is currently being edited: { recordId, fieldName }
    _activeEdit = null;

    // Tracks record Ids that this client just saved, so we can suppress
    // the CDC echo for our own writes
    _recentlySavedIds = new Set();

    // ─── Picklist options for Stage ───────────────────────────────
    // Hardcoded for the POC. In production, use getPicklistValues wire adapter.
    get stageOptions() {
        return [
            { label: "Prospecting", value: "Prospecting" },
            { label: "Qualification", value: "Qualification" },
            { label: "Needs Analysis", value: "Needs Analysis" },
            { label: "Value Proposition", value: "Value Proposition" },
            { label: "Id. Decision Makers", value: "Id. Decision Makers" },
            { label: "Perception Analysis", value: "Perception Analysis" },
            { label: "Proposal/Price Quote", value: "Proposal/Price Quote" },
            { label: "Negotiation/Review", value: "Negotiation/Review" },
            { label: "Closed Won", value: "Closed Won" },
            { label: "Closed Lost", value: "Closed Lost" }
        ];
    }

    get recordCountLabel() {
        return `${this.rows.length} records`;
    }

    // ─── Wire: Fetch Opportunities ───────────────────────────────
    @wire(getOpportunities)
    wiredOpportunities(result) {
        this._wiredResult = result;
        const { data, error: err } = result;
        if (data) {
            this.rows = data.map((opp) => this._buildRow(opp));
            this.error = undefined;
        } else if (err) {
            this.error = this._reduceErrors(err);
            this.rows = [];
        }
        this.isLoading = false;
    }

    // ─── Lifecycle ───────────────────────────────────────────────
    connectedCallback() {
        this._subscribeToCdc();
        this._registerEmpApiErrorListener();
    }

    disconnectedCallback() {
        this._unsubscribeFromCdc();
    }

    // ─── CDC Subscription ────────────────────────────────────────
    _subscribeToCdc() {
        const replayId = -1; // Subscribe to new events only
        subscribe(CDC_CHANNEL, replayId, (message) => {
            this._handleCdcEvent(message);
        }).then((response) => {
            this.subscription = response;
            console.log("CDC subscription active:", JSON.stringify(response.channel));
        });
    }

    _unsubscribeFromCdc() {
        if (this.subscription) {
            unsubscribe(this.subscription, () => {
                this.subscription = null;
                console.log("CDC unsubscribed");
            });
        }
    }

    _registerEmpApiErrorListener() {
        onError((error) => {
            console.error("EmpApi error:", JSON.stringify(error));
        });
        setDebugFlag(false);
    }

    /**
     * Handles an incoming CDC event.
     * The payload contains the changed fields and the record Id(s).
     */
    _handleCdcEvent(message) {
        const payload = message.data?.payload;
        if (!payload) return;

        const header = payload.ChangeEventHeader;
        if (!header) return;

        const changeType = header.changeType; // CREATE, UPDATE, DELETE, UNDELETE
        const recordIds = header.recordIds || [];

        // We only care about UPDATE for existing rows.
        // CREATE could also be handled to append a new row.
        if (changeType === "UPDATE") {
            this._handleCdcUpdate(recordIds, payload);
        } else if (changeType === "CREATE") {
            this._handleCdcCreate(recordIds);
        } else if (changeType === "DELETE") {
            this._handleCdcDelete(recordIds);
        }
    }

    /**
     * For UPDATE events: check if any changed field is one we display,
     * and if so, update that cell in-place with a flash animation.
     */
    _handleCdcUpdate(recordIds, payload) {
        // Determine which of our displayed fields changed
        const changedFields = GRID_FIELDS.filter(
            (f) => payload[f] !== undefined && payload[f] !== null
        );

        if (changedFields.length === 0) return;

        recordIds.forEach((recordId) => {
            // Suppress echo of our own save
            if (this._recentlySavedIds.has(recordId)) {
                this._recentlySavedIds.delete(recordId);
                return;
            }

            const rowIndex = this.rows.findIndex((r) => r.Id === recordId);
            if (rowIndex === -1) return;

            // Re-fetch the full record to get clean data
            // (CDC payload may have only partial fields)
            getOpportunityById({ recordId })
                .then((freshRecord) => {
                    if (!freshRecord) return;

                    const updatedRow = this._buildRow(freshRecord);
                    // Preserve any active editing state
                    if (
                        this._activeEdit &&
                        this._activeEdit.recordId === recordId
                    ) {
                        const editField = this._activeEdit.fieldName;
                        updatedRow[`editing${editField}`] = true;
                    }
                    // Mark row as "just updated" for flash animation
                    updatedRow.rowClass = "slds-line-height_reset row-flash";

                    // Replace the row immutably
                    this.rows = [
                        ...this.rows.slice(0, rowIndex),
                        updatedRow,
                        ...this.rows.slice(rowIndex + 1)
                    ];

                    // Remove flash class after animation
                    // eslint-disable-next-line @lwc/lwc/no-async-operation
                    setTimeout(() => {
                        this._clearRowFlash(recordId);
                    }, 1500);

                    // Show subtle notification
                    this._showCdcToast(
                        `"${freshRecord.Name}" updated by another user`
                    );
                })
                .catch((err) => {
                    console.error("Error refreshing CDC row:", err);
                });
        });
    }

    /**
     * For CREATE events: re-fetch the full list to include the new record.
     */
    _handleCdcCreate(recordIds) {
        if (recordIds.length > 0) {
            // Suppress echo if we caused the create (unlikely in this grid, but safe)
            const isOwnCreate = recordIds.some((id) =>
                this._recentlySavedIds.has(id)
            );
            if (isOwnCreate) {
                recordIds.forEach((id) => this._recentlySavedIds.delete(id));
                return;
            }
            refreshApex(this._wiredResult);
            this._showCdcToast("A new Opportunity was created");
        }
    }

    /**
     * For DELETE events: remove the row from the local array.
     */
    _handleCdcDelete(recordIds) {
        const idsToRemove = new Set(recordIds);
        const filtered = this.rows.filter((r) => !idsToRemove.has(r.Id));
        if (filtered.length !== this.rows.length) {
            this.rows = filtered;
            this._showCdcToast("An Opportunity was deleted");
        }
    }

    // ─── Inline Editing ──────────────────────────────────────────

    /**
     * Click on a cell → switch to edit mode for that cell.
     */
    handleCellClick(event) {
        const td = event.currentTarget;
        const recordId = td.dataset.recordId;
        const fieldName = td.dataset.field;

        if (!recordId || !fieldName) return;

        // If already editing this cell, do nothing
        if (
            this._activeEdit &&
            this._activeEdit.recordId === recordId &&
            this._activeEdit.fieldName === fieldName
        ) {
            return;
        }

        // Close any previous edit (without saving — blur handler does that)
        this._closeActiveEdit();

        // Open new edit
        this._activeEdit = { recordId, fieldName };
        this._setEditing(recordId, fieldName, true);

        // Focus the input after render
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        setTimeout(() => {
            const input = this.template.querySelector(
                `[data-field="${fieldName}"][data-record-id="${recordId}"]`
            );
            if (input && typeof input.focus === "function") {
                input.focus();
            }
        }, 50);
    }

    /**
     * Blur on an input → save the value and close edit mode.
     */
    handleCellBlur(event) {
        const el = event.target;
        const recordId = el.dataset.recordId;
        const fieldName = el.dataset.field;

        if (!recordId || !fieldName) return;

        // Delay slightly so that a click on the same cell doesn't
        // close and immediately reopen
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        setTimeout(() => {
            // If the active edit already moved to a different cell, skip
            if (
                this._activeEdit &&
                (this._activeEdit.recordId !== recordId ||
                    this._activeEdit.fieldName !== fieldName)
            ) {
                return;
            }
            const newValue = el.value;
            this._saveCell(recordId, fieldName, newValue);
            this._setEditing(recordId, fieldName, false);
            this._activeEdit = null;
        }, 200);
    }

    /**
     * Enter key → commit; Escape → cancel without saving.
     */
    handleCellKeydown(event) {
        if (event.key === "Enter") {
            event.target.blur(); // triggers save via blur
        } else if (event.key === "Escape") {
            // Cancel: revert to original value by not saving
            const recordId = event.target.dataset.recordId;
            const fieldName = event.target.dataset.field;
            this._setEditing(recordId, fieldName, false);
            this._activeEdit = null;
        }
    }

    /**
     * Picklist change handler — save immediately.
     */
    handlePicklistChange(event) {
        const el = event.target;
        const recordId = el.dataset.recordId;
        const fieldName = el.dataset.field;
        const newValue = event.detail.value;

        // Update local row
        this._updateLocalRow(recordId, fieldName, newValue);
        this._saveCell(recordId, fieldName, newValue);
        this._setEditing(recordId, fieldName, false);
        this._activeEdit = null;
    }

    /**
     * Refresh button handler.
     */
    handleRefresh() {
        this.isLoading = true;
        refreshApex(this._wiredResult).then(() => {
            this.isLoading = false;
        });
    }

    // ─── Save Logic ──────────────────────────────────────────────

    _saveCell(recordId, fieldName, newValue) {
        const row = this.rows.find((r) => r.Id === recordId);
        if (!row) return;

        // No-op if value hasn't changed
        const currentValue = row[fieldName];
        const normalizedNew =
            newValue === "" || newValue === undefined ? null : newValue;
        const normalizedCurrent =
            currentValue === "" || currentValue === undefined
                ? null
                : currentValue;

        if (String(normalizedNew) === String(normalizedCurrent)) return;

        // Optimistic update: apply the new value locally immediately
        this._updateLocalRow(recordId, fieldName, newValue);

        // Flag this record so we suppress the CDC echo
        this._recentlySavedIds.add(recordId);

        // Persist to server
        const fieldValueStr = newValue != null ? String(newValue) : null;
        updateField({ recordId, fieldName, fieldValue: fieldValueStr })
            .then(() => {
                // Success — already reflected in UI
            })
            .catch((err) => {
                // Revert optimistic update
                this._updateLocalRow(recordId, fieldName, currentValue);
                this._recentlySavedIds.delete(recordId);

                this.dispatchEvent(
                    new ShowToastEvent({
                        title: "Save failed",
                        message: this._reduceErrors(err),
                        variant: "error"
                    })
                );
            });
    }

    // ─── Row Helpers ─────────────────────────────────────────────

    _buildRow(record) {
        return {
            Id: record.Id,
            Name: record.Name,
            StageName: record.StageName,
            Amount: record.Amount,
            CloseDate: record.CloseDate,
            formattedAmount: this._formatCurrency(record.Amount),
            stageClass: this._stageClass(record.StageName),
            rowClass: "slds-line-height_reset",
            editingName: false,
            editingStageName: false,
            editingAmount: false,
            editingCloseDate: false
        };
    }

    _updateLocalRow(recordId, fieldName, value) {
        this.rows = this.rows.map((r) => {
            if (r.Id !== recordId) return r;
            const updated = { ...r, [fieldName]: value };
            if (fieldName === "Amount") {
                updated.formattedAmount = this._formatCurrency(value);
            }
            if (fieldName === "StageName") {
                updated.stageClass = this._stageClass(value);
            }
            return updated;
        });
    }

    _setEditing(recordId, fieldName, isEditing) {
        const editKey = `editing${fieldName}`;
        this.rows = this.rows.map((r) => {
            if (r.Id !== recordId) return r;
            return { ...r, [editKey]: isEditing };
        });
    }

    _closeActiveEdit() {
        if (this._activeEdit) {
            this._setEditing(
                this._activeEdit.recordId,
                this._activeEdit.fieldName,
                false
            );
            this._activeEdit = null;
        }
    }

    _clearRowFlash(recordId) {
        this.rows = this.rows.map((r) => {
            if (r.Id !== recordId) return r;
            return { ...r, rowClass: "slds-line-height_reset" };
        });
    }

    _formatCurrency(value) {
        if (value == null) return "—";
        return new Intl.NumberFormat("en-US", {
            style: "currency",
            currency: "USD",
            minimumFractionDigits: 0,
            maximumFractionDigits: 0
        }).format(value);
    }

    _stageClass(stage) {
        if (!stage) return "";
        if (stage === "Closed Won") return "stage-won";
        if (stage === "Closed Lost") return "stage-lost";
        return "stage-open";
    }

    // ─── CDC Toast ───────────────────────────────────────────────

    _showCdcToast(message) {
        this.cdcToastMessage = message;
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        setTimeout(() => {
            this.cdcToastMessage = null;
        }, 3000);
    }

    // ─── Error Reduction ─────────────────────────────────────────

    _reduceErrors(error) {
        if (typeof error === "string") return error;
        if (error?.body?.message) return error.body.message;
        if (error?.message) return error.message;
        if (Array.isArray(error?.body)) {
            return error.body.map((e) => e.message).join(", ");
        }
        return "Unknown error";
    }
}
