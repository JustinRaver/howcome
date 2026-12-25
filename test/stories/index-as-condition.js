const roles = ['admin', 'editor'];
const isAllowed = (role) => (roles.indexOf(role) ? true : false);

if (isAllowed('guest')) throw new Error('A guest is allowed');
