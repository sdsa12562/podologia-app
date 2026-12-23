const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');

const rootDir = path.resolve(__dirname, '..');
const logoPath = path.join(rootDir, 'public', 'assets', 'logo.png');
const outAssetPath = path.join(rootDir, 'public', 'assets', 'Guia_Rapida_Cuidando_Tus_Pies.pdf');
const desktopPath = process.env.DESKTOP_DIR
  ? path.join(process.env.DESKTOP_DIR, 'Guia_Rapida_Cuidando_Tus_Pies.pdf')
  : null;

function drawSectionCard(doc, { x, y, w, h, accentColor, badgeText, title, bullets }) {
  // Card container
  doc.save();
  doc.roundedRect(x, y, w, h, 8).fillAndStroke('#ffffff', '#cbd5e1');
  // Top accent strip
  doc.roundedRect(x, y, w, 26, 8).fill(accentColor);
  doc.rect(x, y + 16, w, 10).fill(accentColor);

  // Badge pill
  doc
    .font('Helvetica-Bold')
    .fontSize(7.5)
    .fillColor('#ffffff')
    .text(badgeText.toUpperCase(), x + 10, y + 8, { width: w - 20 });

  // Title inside card
  let cy = y + 34;
  doc
    .font('Helvetica-Bold')
    .fontSize(10.5)
    .fillColor('#0f172a')
    .text(title, x + 11, cy, { width: w - 22 });
  cy = doc.y + 5;

  // Bullet items
  for (const item of bullets) {
    // Small colored dot
    doc.circle(x + 15, cy + 4.2, 2.2).fill(accentColor);

    if (item.lead) {
      doc
        .font('Helvetica-Bold')
        .fontSize(8.5)
        .fillColor('#0f172a')
        .text(`${item.lead} `, x + 22, cy, { width: w - 33, continued: true })
        .font('Helvetica')
        .fillColor('#334155')
        .text(item.text, { width: w - 33, lineGap: 1.5 });
    } else {
      doc
        .font('Helvetica')
        .fontSize(8.5)
        .fillColor('#334155')
        .text(item.text, x + 22, cy, { width: w - 33, lineGap: 1.5 });
    }
    cy = doc.y + 4.5;
  }
  doc.restore();
}

function generatePdf(targetPath) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margins: { top: 26, bottom: 16, left: 34, right: 34 },
      autoFirstPage: true,
    });

    const stream = fs.createWriteStream(targetPath);
    doc.pipe(stream);

    const pageW = doc.page.width; // 612
    const margin = 34;
    const contentW = pageW - margin * 2; // 544

    // Header Banner
    doc.save();
    doc.roundedRect(margin, 28, contentW, 74, 10).fill('#047857');
    doc.roundedRect(margin + contentW - 140, 28, 140, 74, 10).fill('#0f766e');
    doc.rect(margin + contentW - 140, 28, 14, 74).fill('#0f766e');

    if (fs.existsSync(logoPath)) {
      doc.save();
      doc.circle(margin + 40, 65, 27).fill('#ffffff');
      doc.circle(margin + 40, 65, 25).clip();
      doc.image(logoPath, margin + 15, 40, { width: 50, height: 50 });
      doc.restore();
    }

    doc
      .font('Helvetica-Bold')
      .fontSize(17)
      .fillColor('#ffffff')
      .text('Cuidando Tus Pies', margin + 78, 41);
    doc
      .font('Helvetica')
      .fontSize(9.5)
      .fillColor('#d1fae5')
      .text('Guía Rápida de Operación · Para Podóloga (Dinorah) y Asistente', margin + 78, 62);
    doc
      .font('Helvetica-Bold')
      .fontSize(8)
      .fillColor('#ecfdf5')
      .text('Hoja de referencia de 1 página · Imprimir y tener cerca de la PC', margin + 78, 78);

    doc
      .font('Helvetica-Bold')
      .fontSize(8)
      .fillColor('#ccfbf1')
      .text('SISTEMA LOCAL', margin + contentW - 128, 46, { width: 116, align: 'right' })
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#ffffff')
      .text('100% Privado\nSin internet requerido\nVersión 1.0.2', margin + contentW - 128, 58, {
        width: 116,
        align: 'right',
        lineGap: 1.5,
      });
    doc.restore();

    // 2x2 Grid of Crisp Reference Cards
    const gap = 12;
    const colW = (contentW - gap) / 2;
    const row1Y = 114;
    const row1H = 278;
    const row2Y = row1Y + row1H + 12;
    const row2H = 286;

    // Card 1: Accesos y Contraseñas
    drawSectionCard(doc, {
      x: margin,
      y: row1Y,
      w: colW,
      h: row1H,
      accentColor: '#047857',
      badgeText: '1 · Inicio de sesión y permisos',
      title: 'Accesos iniciales (cambiar al iniciar)',
      bullets: [
        {
          lead: 'Podóloga (Admin):',
          text: 'usuario podologa · clave inicial podologia123. Acceso total: precios, tarifas VIP, inventario, Bitácora, firma, personal y restauración.',
        },
        {
          lead: 'Asistente:',
          text: 'usuario asistente · clave inicial asistente123. Puede atender expedientes, consultas, agenda, cobros y OCR (sin editar precios, inventario ni Bitácora).',
        },
        {
          lead: 'Cambiar contraseña:',
          text: 'Entra a Configuración (abajo izquierda) > Seguridad, contraseñas y personal > Cambiar mi contraseña.',
        },
        {
          lead: 'Permanecer conectada:',
          text: 'Por seguridad la app pide clave al abrir. Si deseas entrar directo, marca "Mantener sesión iniciada" en el login.',
        },
        {
          lead: 'Firma automática:',
          text: 'En Configuración > Firma profesional guardada, Dinorah dibuja o sube su firma 1 vez para prellenar todos los PDFs.',
        },
      ],
    });

    // Card 2: Enlace de Fotos en iPhone
    drawSectionCard(doc, {
      x: margin + colW + gap,
      y: row1Y,
      w: colW,
      h: row1H,
      accentColor: '#0f766e',
      badgeText: '2 · Fotos desde el celular (Wi-Fi)',
      title: 'Agregar el acceso directo al iPhone',
      bullets: [
        {
          lead: 'Paso 1 (Mismo Wi-Fi):',
          text: 'Verifica que el iPhone y la computadora de la clínica estén conectados a la misma red Wi-Fi.',
        },
        {
          lead: 'Paso 2 (Escanear 1 vez):',
          text: 'En la PC abre Escáner OCR o Fotos de consulta > toca "Desde el celular (QR)" y escanea con la cámara del iPhone.',
        },
        {
          lead: 'Paso 3 (Abrir en Safari):',
          text: 'Abre el enlace en Safari. Si aparece un aviso de conexión local (HTTP), toca "Continuar al sitio" (es tu propia red, sin nube).',
        },
        {
          lead: 'Paso 4 (Guardar ícono):',
          text: 'En Safari toca el botón Compartir (cuadro con flecha hacia arriba) > "Agregar a pantalla de inicio" > Agregar.',
        },
        {
          lead: 'Uso diario:',
          text: 'Ya no necesitas volver a escanear el QR. Abre el ícono en tu iPhone, toma la foto y llega al instante a la pantalla abierta en la PC.',
        },
      ],
    });

    // Card 3: Respaldos y Restauración
    drawSectionCard(doc, {
      x: margin,
      y: row2Y,
      w: colW,
      h: row2H,
      accentColor: '#0369a1',
      badgeText: '3 · Seguridad de datos locales',
      title: 'Cómo respaldar y restaurar',
      bullets: [
        {
          lead: 'Dónde están tus datos:',
          text: 'En Configuración > Carpeta de datos (botón "Abrir en Explorador"). Ahí viven podologia.db y la carpeta uploads/.',
        },
        {
          lead: 'Respaldo automático diario:',
          text: 'Ya viene activo todos los días. En Configuración puedes elegir cuántos días conservar y apuntarlo a OneDrive, Google Drive o memoria USB.',
        },
        {
          lead: 'Respaldo manual en 1 clic:',
          text: 'Toca "Crear respaldo ahora (Carpeta / USB)" para guardar un .zip completo con expedientes, fotos y PDFs en una memoria USB.',
        },
        {
          lead: 'Descargar base de datos:',
          text: 'Usa "Descargar base de datos (.db)" si necesitas una copia directa del archivo SQLite.',
        },
        {
          lead: 'Cómo restaurar (Admin):',
          text: 'En Configuración > Respaldos toca "Restaurar" en un respaldo listado o elige un .zip desde USB. Antes de reemplazar, la app crea copia de seguridad.',
        },
      ],
    });

    // Card 4: Atajos, Flujo y Actualizaciones
    drawSectionCard(doc, {
      x: margin + colW + gap,
      y: row2Y,
      w: colW,
      h: row2H,
      accentColor: '#355f42',
      badgeText: '4 · Productividad y actualizaciones',
      title: 'Atajos rápidos y actualizar versión',
      bullets: [
        {
          lead: 'Salto rápido (Ctrl + K):',
          text: 'Presiona Ctrl + K (o la barra "Buscar paciente...") desde cualquier pantalla para abrir un paciente o cambiar de módulo en 1 segundo.',
        },
        {
          lead: 'Más espacio en pantalla:',
          text: 'Usa el botón « arriba del menú izquierdo para colapsarlo a barra de íconos al trabajar en Mapa Podal o Cobros.',
        },
        {
          lead: 'Consulta en 1 solo flujo:',
          text: 'Consentimiento > Diagnóstico ("Cargar Mapa anterior" + "Insumos") > Cobro (precios VIP automáticos) > Próxima cita > Enviar por WhatsApp.',
        },
        {
          lead: 'Pacientes VIP y estatus:',
          text: 'Activo = consulta en los últimos 3 meses. VIP dorado = 3 o más consultas en el año actual (o marcado manualmente).',
        },
        {
          lead: 'Actualizar versión (GitHub):',
          text: 'En Configuración > Actualizaciones del sistema > "Buscar actualizaciones". Instala nuevas versiones (1.0.1+) sin borrar ningún expediente.',
        },
      ],
    });

    // Bottom Tip Strip
    const footerBoxY = row2Y + row2H + 12;
    doc.save();
    doc.roundedRect(margin, footerBoxY, contentW, 44, 8).fillAndStroke('#f0fdf4', '#bbf7d0');
    doc
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .fillColor('#065f46')
      .text('IMPORTANTE EN EL PRIMER USO:', margin + 12, footerBoxY + 9, { continued: true })
      .font('Helvetica')
      .fillColor('#1e293b')
      .text(
        '  1) Si Windows Firewall pide permiso de red, marca "Redes privadas" y toca Permitir para que funcione el enlace del celular.  2) Cambia las contraseñas iniciales antes de capturar pacientes reales.',
        { width: contentW - 24, lineGap: 2 }
      );
    doc.restore();

    // Crisp Page Footer (stays strictly on page 1)
    doc
      .font('Helvetica')
      .fontSize(7.5)
      .fillColor('#64748b')
      .text(
        'Cuidando Tus Pies · Podología Clínica Integral · Dinorah Salas Blancarte · Guía Rápida (1 página)',
        margin,
        754,
        { width: contentW, align: 'center', lineBreak: false }
      );

    doc.end();
    stream.on('finish', () => resolve());
    stream.on('error', reject);
  });
}

(async () => {
  await generatePdf(outAssetPath);
  const stat = fs.statSync(outAssetPath);
  console.log(`Generated quick guide PDF: ${outAssetPath} (${stat.size} bytes)`);
  if (desktopPath) {
    fs.copyFileSync(outAssetPath, desktopPath);
    console.log(`Copied quick guide PDF to Desktop: ${desktopPath}`);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
