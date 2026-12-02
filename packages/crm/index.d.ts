import type {
    CustomerCreateResponse,
    CustomerDeleteResponse,
    CustomerUpdateResponse,
    CreateCustomersResponse,
    Customer,
    DeleteCustomersResponse,
    UpdateCustomersResponse
} from '@scout9/admin';

type CustomerRecord = Customer & { $id: string };

/**
 * A default customer CRM API
 */
export default class Scout9CRM {

    /**
     * @param opts User API key issued in Scout9 Web.
     */
    constructor(opts: {
        apiKey?: string
    });

    /**
     *
     * @param {{field: string; operator: string; value: any} | undefined} query - query object
     * @param {number | undefined} page - page number
     * @param {number | undefined} limit - page limit
     * @param {string | undefined} orderBy - key of document to order by
     * @param {string | number | undefined} endAt - value of key
     * @param {string | number | undefined} startAt - value of key
     * The v1 Customer list currently supports a filter without pagination.
     */
    public query(
        query?: {
            field: string;
            operator: string;
            value: any
        } | undefined,
        page?: number | undefined,
        limit?: number | undefined,
        orderBy?: string | undefined,
        endAt?: string | number | undefined,
        startAt?: string | number | undefined
    ): Promise<CustomerRecord[]>;

    /**
     *
     * @param {string} id
     * @returns The matching Customer, or null for a 404 response.
     */
    public get(id: string): Promise<CustomerRecord | null>;

    /**
     * Add one or more customers
     * @param {(import('@scout9/admin').Customer | Array<import('@scout9/admin').Customer>)} customerOrCustomers
     * @returns {Promise<import('@scout9/admin').CreateCustomersResponse | import('@scout9/admin').CreateCustomerResponse>}
     */
    public add(customerOrCustomers: Customer | Customer[]): Promise<CustomerCreateResponse | CreateCustomersResponse>;

    /**
     * Update one or more customers
     * @param {(Partial<import('@scout9/admin').Customer> & {$id: string;}) | Array<(Partial<import('@scout9/admin').Customer> & {$id: string;})>} updateOrUpdates
     * @returns {Promise<import('@scout9/admin').UpdateCustomersResponse | import('@scout9/admin').UpdateCustomerResponse>}
     */
    public update(updateOrUpdates: Partial<Customer> & {
        $id: string;
    } | Array<Partial<Customer> & {
        $id: string;
    }>): Promise<CustomerUpdateResponse | UpdateCustomersResponse>;

    /**
     * Remove one or more customers
     * @param {string | string[]} idOrIds
     * @returns {Promise<import('@scout9/admin').DeleteCustomersResponse | import('@scout9/admin').DeleteCustomerResponse>}
     */
    public remove(idOrIds: string | string[]): Promise<CustomerDeleteResponse | DeleteCustomersResponse>;

}

export { Scout9CRM };
