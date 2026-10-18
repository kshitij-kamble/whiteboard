const canvas = document.querySelector<HTMLCanvasElement>("#board");
if (!canvas) throw new Error('index.html is missing <canvas id="board">');

console.log("canvas CSS size:", canvas.clientWidth, canvas.clientHeight);
console.log("devicePixelRatio:", window.devicePixelRatio);
