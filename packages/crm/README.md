# Scout9 CRM

By default every `@scout9/app` is created using this CRM package which basically adds a default database to handle CRM
related information to be enrich your customer experience.

## Installation

```bash
npm install @scout9/crm --save
```

## Usage

```js
import { Scout9CRM } from '@scout9/crm';

const crm = new Scout9CRM({apiKey: process.env.SCOUT9_USER_API_KEY});

crm.get('customerId')
.then(customer => {
    console.log(customer);
});

// Add any customer relevant information you need to better help guide your @scout9/app
crm.add({name: 'John Doe', email: 'john@example.com', premiumCustomer: true})
.then(({id}) => {
    console.log('Customer created with id: ' + id);
});
```

Use a User API key issued in Scout9 Web. Requests send it as `Authorization: Bearer`. Customer creation requires a valid email or phone. Middleware assigns the Customer ID.

`query()` lists Customers and accepts an optional filter. The v1 Customer list has no pagination support. `get()` returns `null` for a missing Customer.

Customer update and bulk delete currently require Middleware fixes. The update handler rejects the target `$id` required by OpenAPI, and the bulk delete handler receives the parsed query object where it expects an array. Singular delete uses a separate handler.
