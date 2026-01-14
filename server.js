const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { formidable } = require('formidable');
const db = require('./db/database');

const fsPromises = fs.promises;

const PORT = 3001;


const MIME_TYPES = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
};

const UPLOAD_BASE = path.join(__dirname, 'public', 'uploads');
const PDF_DIR = path.join(UPLOAD_BASE, 'pdfs');
const VIDEO_DIR = path.join(UPLOAD_BASE, 'videos');

ensureUploadDirs();
initializeCourseSchema().catch((err) => console.error('Schema init error:', err));

function ensureUploadDirs() {
  [UPLOAD_BASE, PDF_DIR, VIDEO_DIR].forEach((dir) => {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  });
}

async function initializeCourseSchema() {
  await db.query(`
    ALTER TABLE course
    ADD COLUMN IF NOT EXISTS intro_pdf_path TEXT
  `);
  await db.query(`
    ALTER TABLE course
    ADD COLUMN IF NOT EXISTS video_path TEXT
  `);
  await db.query(`
    CREATE TABLE IF NOT EXISTS course_lesson (
      lesson_id SERIAL PRIMARY KEY,
      course_id INTEGER REFERENCES course(course_id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      content TEXT,
      pdf_path TEXT,
      video_path TEXT,
      order_index INTEGER DEFAULT 0
    )
  `);
  await db.query(`
    ALTER TABLE "user"
    ADD COLUMN IF NOT EXISTS balance NUMERIC(12,2) DEFAULT 0
  `);
}

function sanitizeFileName(name = '') {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9.\-]/g, '_');
}

function getSingleFile(file) {
  if (!file) return null;
  return Array.isArray(file) ? file[0] : file;
}

function getFieldValue(value) {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

async function moveUploadedFile(file, targetDir, allowedExts, allowedMimes) {
  const currentFile = getSingleFile(file);
  if (!currentFile) return null;

  const ext = path.extname(currentFile.originalFilename || '').toLowerCase();
  if (!allowedExts.includes(ext) || (allowedMimes && !allowedMimes.includes(currentFile.mimetype))) {
    await fsPromises.unlink(currentFile.filepath).catch(() => {});
    throw new Error('INVALID_FILE_TYPE');
  }

  const safeName = `${Date.now()}-${sanitizeFileName(currentFile.originalFilename || 'file')}`;
  const finalPath = path.join(targetDir, safeName);
  try {
    await fsPromises.rename(currentFile.filepath, finalPath);
  } catch (error) {
    if (error.code === 'EXDEV') {
      await fsPromises.copyFile(currentFile.filepath, finalPath);
      await fsPromises.unlink(currentFile.filepath).catch(() => {});
    } else {
      throw error;
    }
  }
  return `/uploads/${path.basename(targetDir)}/${safeName}`.replace(/\\/g, '/');
}

function parseMultipartForm(req) {
  return new Promise((resolve, reject) => {
    const form = formidable({
      multiples: false,
      maxFileSize: 200 * 1024 * 1024, // 200MB cap
      keepExtensions: true,
    });

    form.parse(req, (err, fields, files) => {
      if (err) {
        reject(err);
        return;
      }
      resolve({ fields, files });
    });
  });
}

async function handleCourseUploadRequest(req, res) {
  try {
    const { fields, files } = await parseMultipartForm(req);
    const title = (getFieldValue(fields.title) || '').trim();
    const description = (getFieldValue(fields.description) || '').trim();
    const priceValue = Number(getFieldValue(fields.price) || 0);
    const instructorId = Number(getFieldValue(fields.instructorId));
    const introYoutubeUrl = (getFieldValue(fields.introYoutubeUrl) || '').trim();

    if (!title || !description || Number.isNaN(priceValue) || priceValue < 0 || Number.isNaN(instructorId)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: 'Thiếu thông tin khóa học hợp lệ' }));
      return;
    }

    const lessonsMetaRaw = getFieldValue(fields.lessonsMeta) || '[]';
    let lessonsMeta;
    try {
      lessonsMeta = JSON.parse(lessonsMetaRaw);
      if (!Array.isArray(lessonsMeta)) {
        lessonsMeta = [];
      }
    } catch (e) {
      // Nếu dữ liệu chương không hợp lệ thì coi như không có chương nào,
      // nhưng vẫn cho phép tạo khóa học chỉ với mô tả chung
      lessonsMeta = [];
    }

    const instructors = await db.query(`
      SELECT user_id, role FROM "user" WHERE user_id = $1
    `, [instructorId]);

    if (instructors.length === 0 || instructors[0].role !== 'instructor') {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: 'Chỉ giảng viên mới có thể đăng khóa học' }));
      return;
    }

    const courses = await db.query(`
      INSERT INTO course (title, description, price, instructor_id, video_path)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING *
    `, [title, description, priceValue, instructorId, introYoutubeUrl || null]);

    const course = courses[0];

    for (let i = 0; i < lessonsMeta.length; i++) {
      const meta = lessonsMeta[i] || {};
      const idx = typeof meta.index === 'number' ? meta.index : i;
      const lessonTitle = (meta.title || '').trim();
      const lessonContent = (meta.content || '').trim();
      const youtubeUrl = (meta.youtubeUrl || '').trim();

      const pdfFile = files[`lessonPdf_${idx}`];
      const youtubeUrlFromForm = getFieldValue(fields[`lessonYoutube_${idx}`]) || youtubeUrl;

      const pdfPath = await moveUploadedFile(pdfFile, PDF_DIR, ['.pdf'], ['application/pdf']);
      const finalYoutubeUrl = youtubeUrlFromForm || null;

      if (!lessonTitle) {
        continue;
      }

      if (!lessonContent && !pdfPath && !finalYoutubeUrl) {
        continue;
      }

      await db.query(`
        INSERT INTO course_lesson (course_id, title, content, pdf_path, video_path, order_index)
        VALUES ($1, $2, $3, $4, $5, $6)
      `, [course.course_id, lessonTitle, lessonContent, pdfPath, finalYoutubeUrl, i]);
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, course }));
  } catch (error) {
    console.error('Upload course error:', error);
    const status = error.message === 'INVALID_FILE_TYPE' ? 400 : 500;
    const message = error.message === 'INVALID_FILE_TYPE'
      ? 'File không đúng định dạng. Chỉ nhận PDF và MP4.'
      : 'Không thể tạo khóa học';

    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, message }));
  }
}

async function handleCourseUpdateRequest(req, res, courseId) {
  try {
    const { fields, files } = await parseMultipartForm(req);
    
    const existingCourses = await db.query(`
      SELECT course_id, instructor_id FROM course WHERE course_id = $1
    `, [courseId]);

    if (existingCourses.length === 0) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: 'Không tìm thấy khóa học' }));
      return;
    }

    const course = existingCourses[0];
    const title = (getFieldValue(fields.title) || '').trim();
    const description = (getFieldValue(fields.description) || '').trim();
    const priceValue = Number(getFieldValue(fields.price) || 0);
    const introYoutubeUrlValue = getFieldValue(fields.introYoutubeUrl);
    const introYoutubeUrl = introYoutubeUrlValue !== undefined && introYoutubeUrlValue !== null
      ? String(introYoutubeUrlValue).trim() || null
      : undefined;

    if (!title || !description || Number.isNaN(priceValue) || priceValue < 0) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: 'Thông tin khóa học không hợp lệ' }));
      return;
    }

    // Update course info including intro YouTube URL
    if (introYoutubeUrl !== undefined) {
      await db.query(`
        UPDATE course
        SET title = $1, description = $2, price = $3, video_path = $4
        WHERE course_id = $5
      `, [title, description, priceValue, introYoutubeUrl, courseId]);
    } else {
      await db.query(`
        UPDATE course
        SET title = $1, description = $2, price = $3
        WHERE course_id = $4
      `, [title, description, priceValue, courseId]);
    }

    const lessonsMetaRaw = getFieldValue(fields.lessonsMeta) || '[]';
    let lessonsMeta;
    try {
      lessonsMeta = JSON.parse(lessonsMetaRaw);
    } catch (e) {
      lessonsMeta = [];
    }

    if (Array.isArray(lessonsMeta)) {
      for (let i = 0; i < lessonsMeta.length; i++) {
        const meta = lessonsMeta[i] || {};
        const idx = typeof meta.index === 'number' ? meta.index : i;
        const lessonId = meta.lessonId ? Number(meta.lessonId) : null;
        const lessonTitle = (meta.title || '').trim();
        const lessonContent = (meta.content || '').trim();
        const youtubeUrl = (meta.youtubeUrl || '').trim();

        const pdfFile = files[`lessonPdf_${idx}`];
        const youtubeFieldValue = getFieldValue(fields[`lessonYoutube_${idx}`]);
        const youtubeUrlFromForm = (youtubeFieldValue !== undefined && youtubeFieldValue !== null) 
          ? String(youtubeFieldValue).trim() 
          : (youtubeUrl || null);

        let pdfPath = null;
        let finalYoutubeUrl = undefined; // undefined = don't change, null = clear, string = set

        if (pdfFile) {
          pdfPath = await moveUploadedFile(pdfFile, PDF_DIR, ['.pdf'], ['application/pdf']);
        }

        // If field was explicitly sent (even if empty), process it
        if (youtubeFieldValue !== undefined) {
          finalYoutubeUrl = youtubeUrlFromForm || null; // empty string becomes null (clear)
        } else if (youtubeUrl) {
          // Fallback to meta.youtubeUrl if field wasn't sent
          finalYoutubeUrl = youtubeUrl.trim() || null;
        }

        if (lessonId) {
          if (lessonTitle || lessonContent || pdfPath || finalYoutubeUrl !== undefined) {
            const existingLesson = await db.query(`
              SELECT pdf_path, video_path FROM course_lesson WHERE lesson_id = $1
            `, [lessonId]);

            const currentPdfPath = existingLesson.length > 0 ? existingLesson[0].pdf_path : null;
            const currentVideoPath = existingLesson.length > 0 ? existingLesson[0].video_path : null;

            // If YouTube URL is explicitly set, use it; otherwise keep existing
            let videoPathToUse;
            if (finalYoutubeUrl !== undefined) {
              videoPathToUse = finalYoutubeUrl; // can be null to clear, or string to set
            } else {
              videoPathToUse = currentVideoPath; // keep existing
            }

            await db.query(`
              UPDATE course_lesson
              SET title = $1, content = $2, pdf_path = COALESCE($3, pdf_path), video_path = $4, order_index = $5
              WHERE lesson_id = $6
            `, [lessonTitle, lessonContent, pdfPath || currentPdfPath, videoPathToUse, i, lessonId]);
          }
        } else {
          if (lessonTitle && (lessonContent || pdfPath || finalYoutubeUrl)) {
            await db.query(`
              INSERT INTO course_lesson (course_id, title, content, pdf_path, video_path, order_index)
              VALUES ($1, $2, $3, $4, $5, $6)
            `, [courseId, lessonTitle, lessonContent, pdfPath, finalYoutubeUrl, i]);
          }
        }
      }
    }

    const updatedCourses = await db.query(`
      SELECT * FROM course WHERE course_id = $1
    `, [courseId]);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, course: updatedCourses[0] }));
  } catch (error) {
    console.error('Update course error:', error);
    const status = error.message === 'INVALID_FILE_TYPE' ? 400 : 500;
    const message = error.message === 'INVALID_FILE_TYPE'
      ? 'File không đúng định dạng. Chỉ nhận PDF và MP4.'
      : 'Không thể cập nhật khóa học';

    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, message }));
  }
}


function parseRequestBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk.toString();
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(error);
      }
    });
  });
}

function serveStaticFile(filePath, res) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('404 Not Found');
      return;
    }
    
    const ext = path.extname(filePath);
    const contentType = MIME_TYPES[ext] || 'text/plain';
    
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(data);
  });
}

async function handleAPI(req, res, url, method) {

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  

  if (method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }
  
  try {
    if (url === '/api/courses' && method === 'GET') {
      const courses = await db.query(`
        SELECT c.*, u.username as instructor_name
        FROM course c
        LEFT JOIN "user" u ON c.instructor_id = u.user_id
        ORDER BY c.created_at DESC
      `);
      
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, courses }));
      return;
    }
    
    if (url.match(/^\/api\/courses\/\d+$/) && method === 'GET') {
      const courseId = url.split('/')[3];
      const courses = await db.query(`
        SELECT c.*, u.username as instructor_name
        FROM course c
        LEFT JOIN "user" u ON c.instructor_id = u.user_id
        WHERE c.course_id = $1
      `, [courseId]);
      
      if (courses.length === 0) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Không tìm thấy khóa học' }));
        return;
      }

      const lessons = await db.query(`
        SELECT lesson_id, course_id, title, content, pdf_path, video_path, order_index
        FROM course_lesson
        WHERE course_id = $1
        ORDER BY order_index ASC, lesson_id ASC
      `, [courseId]);

      // Count number of enrollments
      const enrollmentCount = await db.query(`
        SELECT COUNT(*) as count
        FROM enrollment
        WHERE course_id = $1
      `, [courseId]);
      
      const course = courses[0];
      course.enrollment_count = enrollmentCount.length > 0 ? Number(enrollmentCount[0].count) : 0;
      
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, course: course, lessons }));
      return;
    }
    
    
    if (url.startsWith('/api/courses/search') && method === 'GET') {
      const urlParams = new URL(url, `http://localhost:${PORT}`);
      const keyword = urlParams.searchParams.get('q') || '';
      
      const courses = await db.query(`
        SELECT c.*, u.username as instructor_name
        FROM course c
        LEFT JOIN "user" u ON c.instructor_id = u.user_id
        WHERE c.title ILIKE $1 OR c.description ILIKE $1
        ORDER BY c.created_at DESC
      `, [`%${keyword}%`]);
      
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, courses }));
      return;
    }
    
    
    if (url === '/api/auth/register' && method === 'POST') {
      const body = await parseRequestBody(req);
      const { username, password, role } = body;
      
      if (!username || !password) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Thiếu thông tin' }));
        return;
      }
      
      const userRole = role === 'instructor' ? 'instructor' : 'student';

      try {
        const users = await db.query(`
          INSERT INTO "user" (username, password, role)
          VALUES ($1, $2, $3)
          RETURNING user_id, username, role, balance, created_at
        `, [username, password, userRole]);
        
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, user: users[0] }));
      } catch (error) {
        if (error.code === '23505') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'Tên đăng nhập đã tồn tại' }));
        } else {
          throw error;
        }
      }
      return;
    }

    if (url === '/api/auth/forgot-password' && method === 'POST') {
      const body = await parseRequestBody(req);
      const { username } = body;

      if (!username) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Thiếu tên đăng nhập' }));
        return;
      }

      const users = await db.query(`
        SELECT user_id, username, role
        FROM "user"
        WHERE username = $1
      `, [username]);

      if (users.length === 0) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Không tìm thấy người dùng' }));
        return;
      }

      const user = users[0];

    
      await db.query(`
        CREATE TABLE IF NOT EXISTS password_reset (
          id SERIAL PRIMARY KEY,
          user_id INTEGER REFERENCES "user"(user_id) ON DELETE CASCADE,
          token TEXT,
          expires_at TIMESTAMP
        )
      `);

      const token = crypto.randomBytes(24).toString('hex');
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000); 

      
      await db.query(`DELETE FROM password_reset WHERE user_id = $1`, [user.user_id]);
      await db.query(`
        INSERT INTO password_reset (user_id, token, expires_at)
        VALUES ($1, $2, $3)
      `, [user.user_id, token, expiresAt]);

      
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, message: 'Token reset đã được tạo', token }));
      return;
    }

    if (url === '/api/auth/reset-password' && method === 'POST') {
      const body = await parseRequestBody(req);
      const { token, newPassword } = body;

      if (!token || !newPassword) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Thiếu token hoặc mật khẩu mới' }));
        return;
      }

      const rows = await db.query(`
        SELECT pr.user_id, pr.expires_at
        FROM password_reset pr
        WHERE pr.token = $1
      `, [token]);

      if (rows.length === 0) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Token không hợp lệ' }));
        return;
      }

      const pr = rows[0];
      const now = new Date();
      if (new Date(pr.expires_at) < now) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Token đã hết hạn' }));
        return;
      }

      await db.query(`
        UPDATE "user" SET password = $1 WHERE user_id = $2
      `, [newPassword, pr.user_id]);

      await db.query(`DELETE FROM password_reset WHERE user_id = $1`, [pr.user_id]);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, message: 'Mật khẩu đã được đặt lại' }));
      return;
    }
    
    if (url === '/api/auth/login' && method === 'POST') {
      const body = await parseRequestBody(req);
      const { username, password } = body;
      
      const users = await db.query(`
        SELECT user_id, username, role, balance, created_at
        FROM "user"
        WHERE username = $1 AND password = $2
      `, [username, password]);
      
      if (users.length === 0) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Sai tên đăng nhập hoặc mật khẩu' }));
        return;
      }
      
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, user: users[0] }));
      return;
    }

    if (url === '/api/wallet/topup' && method === 'POST') {
      const body = await parseRequestBody(req);
      const { userId, amount } = body;

      const value = Number(amount);
      if (!userId || Number.isNaN(value) || value <= 0) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Số tiền nạp không hợp lệ' }));
        return;
      }

      const users = await db.query(`
        SELECT user_id FROM "user" WHERE user_id = $1
      `, [userId]);

      if (users.length === 0) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Không tìm thấy người dùng' }));
        return;
      }

      const updated = await db.query(`
        UPDATE "user"
        SET balance = COALESCE(balance, 0) + $2
        WHERE user_id = $1
        RETURNING balance
      `, [userId, value]);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, balance: updated[0].balance }));
      return;
    }

    if (url.match(/^\/api\/wallet\/balance\/\d+$/) && method === 'GET') {
      const userId = url.split('/')[4];

      const users = await db.query(`
        SELECT balance
        FROM "user"
        WHERE user_id = $1
      `, [userId]);

      if (users.length === 0) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Không tìm thấy người dùng' }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, balance: users[0].balance || 0 }));
      return;
    }
    
    if (url === '/api/courses' && method === 'POST') {
      const contentType = req.headers['content-type'] || '';
      if (!contentType.includes('multipart/form-data')) {
        res.writeHead(415, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Vui lòng tải khóa học bằng biểu mẫu có file (multipart/form-data)' }));
        return;
      }

      await handleCourseUploadRequest(req, res);
      return;
    }
    
   
    if (url === '/api/payment/purchase' && method === 'POST') {
      const body = await parseRequestBody(req);
      const { userId, courseId } = body;
    
      const existing = await db.query(`
        SELECT * FROM enrollment WHERE user_id = $1 AND course_id = $2
      `, [userId, courseId]);
      
      if (existing.length > 0) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Bạn đã mua khóa học này rồi' }));
        return;
      }
      
    
      const courses = await db.query('SELECT price FROM course WHERE course_id = $1', [courseId]);
      
      if (courses.length === 0) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Không tìm thấy khóa học' }));
        return;
      }

      const users = await db.query(`
        SELECT balance FROM "user" WHERE user_id = $1
      `, [userId]);

      if (users.length === 0) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Không tìm thấy người dùng' }));
        return;
      }

      const price = Number(courses[0].price || 0);
      const balance = Number(users[0].balance || 0);

      if (balance < price) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Số dư không đủ, vui lòng nạp thêm tiền' }));
        return;
      }

      const payments = await db.query(`
        INSERT INTO payment (user_id, course_id, amount, status)
        VALUES ($1, $2, $3, 'pending')
        RETURNING *
      `, [userId, courseId, price]);
      
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, payment: payments[0] }));
      return;
    }
    
 
    if (url.match(/^\/api\/payment\/process\/\d+$/) && method === 'POST') {
      const paymentId = url.split('/')[4];
      
   
      const payments = await db.query('SELECT * FROM payment WHERE payment_id = $1', [paymentId]);
      
      if (payments.length === 0) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Không tìm thấy thanh toán' }));
        return;
      }
      
      const payment = payments[0];

      const users = await db.query(`
        SELECT balance FROM "user" WHERE user_id = $1
      `, [payment.user_id]);

      if (users.length === 0) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Không tìm thấy người dùng' }));
        return;
      }

      const currentBalance = Number(users[0].balance || 0);
      const amount = Number(payment.amount || 0);

      if (currentBalance < amount) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Số dư không đủ, vui lòng nạp thêm tiền' }));
        return;
      }

      const updatedUsers = await db.query(`
        UPDATE "user"
        SET balance = balance - $1
        WHERE user_id = $2
        RETURNING balance
      `, [amount, payment.user_id]);

      const newBalance = updatedUsers[0].balance;

      const courses = await db.query(`
        SELECT instructor_id FROM course WHERE course_id = $1
      `, [payment.course_id]);

      if (courses.length > 0 && courses[0].instructor_id) {
        await db.query(`
          UPDATE "user"
          SET balance = balance + $1
          WHERE user_id = $2
        `, [amount, courses[0].instructor_id]);
      }

      await db.query(`
        UPDATE payment SET status = 'completed' WHERE payment_id = $1
      `, [paymentId]);
      
      const enrollments = await db.query(`
        INSERT INTO enrollment (user_id, course_id)
        VALUES ($1, $2)
        RETURNING *
      `, [payment.user_id, payment.course_id]);
      
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ 
        success: true, 
        message: 'Thanh toán thành công!',
        enrollment: enrollments[0],
        balance: newBalance
      }));
      return;
    }
    
    if (url.match(/^\/api\/my-courses\/\d+$/) && method === 'GET') {
      const userId = url.split('/')[3];
      
      const courses = await db.query(`
        SELECT c.*, e.enrolled_at, u.username as instructor_name
        FROM enrollment e
        JOIN course c ON e.course_id = c.course_id
        LEFT JOIN "user" u ON c.instructor_id = u.user_id
        WHERE e.user_id = $1
        ORDER BY e.enrolled_at DESC
      `, [userId]);
      
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, courses }));
      return;
    }

    if (url.match(/^\/api\/instructor\/courses\/\d+$/) && method === 'GET') {
      const instructorId = url.split('/')[4];
      
      const courses = await db.query(`
        SELECT c.*
        FROM course c
        WHERE c.instructor_id = $1
        ORDER BY c.created_at DESC
      `, [instructorId]);
      
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, courses }));
      return;
    }

    if (url.match(/^\/api\/courses\/\d+$/) && method === 'PUT') {
      const courseId = url.split('/')[3];
      const contentType = req.headers['content-type'] || '';
      
      if (!contentType.includes('multipart/form-data')) {
        res.writeHead(415, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Vui lòng cập nhật khóa học bằng biểu mẫu có file (multipart/form-data)' }));
        return;
      }

      await handleCourseUpdateRequest(req, res, courseId);
      return;
    }
    

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, message: 'API không tồn tại' }));
    
  } catch (error) {
    console.error('API Error:', error);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, message: 'Lỗi server' }));
  }
}


const server = http.createServer(async (req, res) => {
  const url = req.url;
  const method = req.method;
  
  console.log(`${method} ${url}`);
  

  if (url.startsWith('/api/')) {
    await handleAPI(req, res, url, method);
    return;
  }
  

  if (url === '/' || url === '/index.html') {
    serveStaticFile(path.join(__dirname, 'public', 'index.html'), res);
    return;
  }
  
 
  const filePath = path.join(__dirname, 'public', url);
  if (fs.existsSync(filePath)) {
    serveStaticFile(filePath, res);
    return;
  }
  

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('404 Not Found');
});

// Start server
server.listen(PORT, () => {
  console.log(`http://localhost:${PORT}`);
});