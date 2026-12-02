import {Scout9CRM} from '@scout9/crm';

const crm = new Scout9CRM({apiKey: process.env.SCOUT9_USER_API_KEY});

/**
 * Example CRM adapter for local development with an explicit User API key.
 */
export const customerDb = {
  query: async (
    query,
    page,
    limit,
    orderBy,
    endAt,
    startAt,
  ) => crm.query(query, page, limit, orderBy, endAt, startAt),
  get: async (id) => crm.get(id),
  add: async (customer) => crm.add(customer),
  update: async (id, updates) => crm.update({...updates, $id: id}),
  remove: async (id) => crm.remove(id)
}
