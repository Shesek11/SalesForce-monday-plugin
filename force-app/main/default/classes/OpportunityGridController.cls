/**
 * Controller for the Live Data Grid LWC.
 * Handles fetching and inline-updating Opportunity records.
 */
public with sharing class OpportunityGridController {

    /**
     * Fetches Opportunities for the grid.
     * Returns up to 200 records ordered by LastModifiedDate descending.
     */
    @AuraEnabled(cacheable=true)
    public static List<Opportunity> getOpportunities() {
        return [
            SELECT Id, Name, StageName, Amount, CloseDate, LastModifiedDate
            FROM Opportunity
            ORDER BY LastModifiedDate DESC
            LIMIT 200
        ];
    }

    /**
     * Saves a single field change for one record.
     * Accepts the record Id, the API field name, and the new value as a string.
     * Performs type coercion based on the field's describe result.
     */
    @AuraEnabled
    public static void updateField(Id recordId, String fieldName, String fieldValue) {
        // Whitelist of editable fields to prevent arbitrary field writes
        Set<String> allowedFields = new Set<String>{
            'Name', 'StageName', 'Amount', 'CloseDate'
        };

        if (!allowedFields.contains(fieldName)) {
            throw new AuraHandledException('Field not editable: ' + fieldName);
        }

        // FLS check
        Schema.DescribeFieldResult fieldDescribe = Schema.SObjectType.Opportunity
            .fields.getMap().get(fieldName).getDescribe();

        if (!fieldDescribe.isUpdateable()) {
            throw new AuraHandledException(
                'Insufficient permissions to edit ' + fieldDescribe.getLabel()
            );
        }

        Opportunity opp = new Opportunity(Id = recordId);

        // Coerce the string value to the correct Apex type
        Schema.DisplayType fieldType = fieldDescribe.getType();

        if (fieldValue == null || fieldValue == '') {
            opp.put(fieldName, null);
        } else if (fieldType == Schema.DisplayType.CURRENCY
                || fieldType == Schema.DisplayType.DOUBLE
                || fieldType == Schema.DisplayType.PERCENT) {
            opp.put(fieldName, Decimal.valueOf(fieldValue));
        } else if (fieldType == Schema.DisplayType.INTEGER) {
            opp.put(fieldName, Integer.valueOf(fieldValue));
        } else if (fieldType == Schema.DisplayType.DATE) {
            opp.put(fieldName, Date.valueOf(fieldValue));
        } else {
            opp.put(fieldName, fieldValue);
        }

        update opp;
    }

    /**
     * Fetches a single Opportunity by Id.
     * Used to refresh a row after receiving a CDC event.
     */
    @AuraEnabled
    public static Opportunity getOpportunityById(Id recordId) {
        List<Opportunity> results = [
            SELECT Id, Name, StageName, Amount, CloseDate, LastModifiedDate
            FROM Opportunity
            WHERE Id = :recordId
            LIMIT 1
        ];
        return results.isEmpty() ? null : results[0];
    }
}
