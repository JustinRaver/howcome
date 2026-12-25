Error.stackTraceLimit = 1;
function f() {
  g();
}
function g() {
  undefined.x;
}
f();
