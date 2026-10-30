// Fondo animado de la pagina (WebGL). Independiente del resto: si el navegador no tiene WebGL,
// simplemente no se pinta. theme.js le avisa al cambiar de tema (window.applyBackgroundTheme).

// Fondo animado "Balatro" de React Bits (reactbits.dev/backgrounds/balatro), portado a WebGL
// sin React ni OGL. Mismo shader; parametros de la URL elegida (colores, pixelFilter 2000,
// sin raton) y spinSpeed bajado de 7 a 2 para que se mueva despacio.
(function balatroBackground() {
  // colores del remolino por tema: [base, remolino, intermedio]
  const BG_THEMES = {
    azul: ['#0e1032', '#164e73', '#12373d'],
    // el tercero es la zona de "fusion" entre los otros dos: un amarillo tan oscuro como lo
    // era el gris anterior (#1c1b17), para que el negro siga dominando
    amarillo: ['#0a0a0a', '#6e5600', '#302500'],
  };
  const themeColors = () => BG_THEMES[document.documentElement.dataset.theme] || BG_THEMES.azul;
  const [color1, color2, color3] = themeColors();
  const BG = {
    spinRotation: -2.0,
    spinSpeed: 2.0,
    color1,
    color2,
    color3,
    contrast: 3.5,
    lighting: 0.4,
    spinAmount: 0.25,
    pixelFilter: 2000.0,
    spinEase: 1.0,
  };

  const canvas = document.getElementById('bgCanvas');
  const gl = canvas.getContext('webgl', { antialias: false, premultipliedAlpha: false });
  if (!gl) {
    canvas.remove();
    return;
  }

  const vertexSrc = `
    attribute vec2 position;
    attribute vec2 uv;
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4(position, 0.0, 1.0);
    }`;

  const fragmentSrc = `
    precision highp float;
    uniform float iTime;
    uniform vec3 iResolution;
    uniform float uSpinRotation;
    uniform float uSpinSpeed;
    uniform vec2 uOffset;
    uniform vec4 uColor1;
    uniform vec4 uColor2;
    uniform vec4 uColor3;
    uniform float uContrast;
    uniform float uLighting;
    uniform float uSpinAmount;
    uniform float uPixelFilter;
    uniform float uSpinEase;
    uniform bool uIsRotate;
    uniform vec2 uMouse;
    varying vec2 vUv;

    vec4 effect(vec2 screenSize, vec2 screen_coords) {
      float pixel_size = length(screenSize.xy) / uPixelFilter;
      vec2 uv = (floor(screen_coords.xy * (1.0 / pixel_size)) * pixel_size - 0.5 * screenSize.xy) / length(screenSize.xy) - uOffset;
      float uv_len = length(uv);

      float speed = (uSpinRotation * uSpinEase * 0.2);
      if (uIsRotate) {
        speed = iTime * speed;
      }
      speed += 302.2;

      float mouseInfluence = (uMouse.x * 2.0 - 1.0);
      speed += mouseInfluence * 0.1;

      float new_pixel_angle = atan(uv.y, uv.x) + speed - uSpinEase * 20.0 * (uSpinAmount * uv_len + (1.0 - uSpinAmount));
      vec2 mid = (screenSize.xy / length(screenSize.xy)) / 2.0;
      uv = (vec2(uv_len * cos(new_pixel_angle) + mid.x, uv_len * sin(new_pixel_angle) + mid.y) - mid);

      uv *= 30.0;
      float baseSpeed = iTime * uSpinSpeed;
      speed = baseSpeed + mouseInfluence * 2.0;

      vec2 uv2 = vec2(uv.x + uv.y);

      for (int i = 0; i < 5; i++) {
        uv2 += sin(max(uv.x, uv.y)) + uv;
        uv += 0.5 * vec2(
          cos(5.1123314 + 0.353 * uv2.y + speed * 0.131121),
          sin(uv2.x - 0.113 * speed)
        );
        uv -= cos(uv.x + uv.y) - sin(uv.x * 0.711 - uv.y);
      }

      float contrast_mod = (0.25 * uContrast + 0.5 * uSpinAmount + 1.2);
      float paint_res = min(2.0, max(0.0, length(uv) * 0.035 * contrast_mod));
      float c1p = max(0.0, 1.0 - contrast_mod * abs(1.0 - paint_res));
      float c2p = max(0.0, 1.0 - contrast_mod * abs(paint_res));
      float c3p = 1.0 - min(1.0, c1p + c2p);
      float light = (uLighting - 0.2) * max(c1p * 5.0 - 4.0, 0.0) + uLighting * max(c2p * 5.0 - 4.0, 0.0);

      return (0.3 / uContrast) * uColor1 + (1.0 - 0.3 / uContrast) * (uColor1 * c1p + uColor2 * c2p + vec4(c3p * uColor3.rgb, c3p * uColor1.a)) + light;
    }

    void main() {
      vec2 uv = vUv * iResolution.xy;
      gl_FragColor = effect(iResolution.xy, uv);
    }`;

  function compile(type, src) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader));
    }
    return shader;
  }

  let program;
  try {
    program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vertexSrc));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragmentSrc));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  } catch (err) {
    console.warn('[klawMo] fondo animado desactivado:', err.message);
    canvas.remove();
    return;
  }
  gl.useProgram(program);

  // Un unico triangulo que cubre toda la pantalla (como el Triangle de OGL)
  function attribute(name, data) {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  }
  attribute('position', [-1, -1, 3, -1, -1, 3]);
  attribute('uv', [0, 0, 2, 0, 0, 2]);

  const u = (name) => gl.getUniformLocation(program, name);
  const hexToVec4 = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).concat(1);

  gl.uniform1f(u('uSpinRotation'), BG.spinRotation);
  gl.uniform1f(u('uSpinSpeed'), BG.spinSpeed);
  gl.uniform2f(u('uOffset'), 0, 0);
  function setColors([c1, c2, c3]) {
    gl.uniform4fv(u('uColor1'), hexToVec4(c1));
    gl.uniform4fv(u('uColor2'), hexToVec4(c2));
    gl.uniform4fv(u('uColor3'), hexToVec4(c3));
  }
  setColors([BG.color1, BG.color2, BG.color3]);
  // el boton de tema llama a esto tras cambiar data-theme: el fondo cambia sin recargar
  window.applyBackgroundTheme = () => {
    setColors(themeColors());
    if (reduceMotion) draw(0); // con "reducir movimiento" no hay bucle que lo repinte
  };
  gl.uniform1f(u('uContrast'), BG.contrast);
  gl.uniform1f(u('uLighting'), BG.lighting);
  gl.uniform1f(u('uSpinAmount'), BG.spinAmount);
  gl.uniform1f(u('uPixelFilter'), BG.pixelFilter);
  gl.uniform1f(u('uSpinEase'), BG.spinEase);
  gl.uniform1i(u('uIsRotate'), 0);
  gl.uniform2f(u('uMouse'), 0.5, 0.5); // sin interaccion con el raton
  const iTime = u('iTime');
  const iResolution = u('iResolution');

  // Resolucion 1:1 con los pixeles CSS (como OGL por defecto): el efecto ya es pixelado y
  // renderizarlo a la densidad de pantalla completa solo gastaria GPU.
  function resize() {
    const w = Math.max(1, Math.floor(window.innerWidth));
    const h = Math.max(1, Math.floor(window.innerHeight));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
      gl.uniform3f(iResolution, w, h, w / h);
    }
  }

  function draw(timeMs) {
    resize();
    gl.uniform1f(iTime, timeMs * 0.001);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // Con "reducir movimiento" activado en el sistema se pinta un solo fotograma fijo
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion) {
    draw(0);
    window.addEventListener('resize', () => draw(0));
  } else {
    // requestAnimationFrame ya se pausa solo con la pestana en segundo plano
    const loop = (t) => {
      draw(t);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
})();
