
const API_URL = 'http://localhost:3001/api';

let currentUser = null;
let lessonIndexCounter = 0;
let enrolledCourseIds = new Set();

document.addEventListener('DOMContentLoaded', () => {
  console.log('appload ok');
  
  restoreUser();

  refreshEnrolledCourses()
    .catch(() => {})
    .finally(() => {
      loadCourses();
    });
  
  setupEventListeners();
  
  updateAuthUI();
  toggleInstructorPanel();
  setupCreateCourseForm();
});


async function apiCall(endpoint, options = {}) {
  try {
    const response = await fetch(`${API_URL}${endpoint}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...options.headers
      }
    });
    
    const data = await response.json();
    return data;
  } catch (error) {
    console.error('API Error:', error);
    showToast('Lỗi kết nối server', 'error');
    throw error;
  }
}

async function refreshEnrolledCourses() {
  if (!currentUser) {
    enrolledCourseIds = new Set();
    return;
  }

  try {
    const data = await apiCall(`/my-courses/${currentUser.user_id}`);
    if (data.success && Array.isArray(data.courses)) {
      enrolledCourseIds = new Set(
        data.courses.map(c => Number(c.course_id))
      );
    }
  } catch (error) {
    console.error('refreshEnrolledCourses error:', error);
  }
}


async function loadCourses() {
  try {
    const data = await apiCall('/courses');
    
    if (data.success) {
      renderCourseList(data.courses);
    }
  } catch (error) {
    document.getElementById('course-list').innerHTML = 
      '<p class="no-courses">Không thể tải khóa học</p>';
  }
}

async function searchCourses(keyword) {
  try {
    const data = await apiCall(`/courses/search?q=${encodeURIComponent(keyword)}`);
    
    if (data.success) {
      renderCourseList(data.courses);
    }
  } catch (error) {
    console.error('Search error:', error);
  }
}

async function viewCourseDetail(courseId) {
  try {
    let courseData;
    let lessons = [];
    let isEnrolled = false;

    if (currentUser) {
      const [courseRes, myCoursesRes] = await Promise.all([
        apiCall(`/courses/${courseId}`),
        apiCall(`/my-courses/${currentUser.user_id}`)
      ]);

      if (courseRes.success) {
        courseData = courseRes.course;
        lessons = Array.isArray(courseRes.lessons) ? courseRes.lessons : [];
      }

      if (myCoursesRes.success && Array.isArray(myCoursesRes.courses)) {
        isEnrolled = myCoursesRes.courses.some(c => c.course_id === courseId);
      }
    } else {
      const courseRes = await apiCall(`/courses/${courseId}`);
      if (courseRes.success) {
        courseData = courseRes.course;
        lessons = Array.isArray(courseRes.lessons) ? courseRes.lessons : [];
      }
    }

    if (courseData) {
      renderCourseDetail(courseData, isEnrolled, lessons);
      showModal('course-detail-modal');
    } else {
      showToast('Không tìm thấy khóa học', 'error');
    }
  } catch (error) {
    showToast('Không tìm thấy khóa học', 'error');
  }
}

async function handleRegister(event) {
  event.preventDefault();
  
  const username = document.getElementById('register-username').value;
  const password = document.getElementById('register-password').value;
  const roleInput = document.querySelector('input[name="register-role"]:checked');
  const role = roleInput ? roleInput.value : 'student';
  
  try {
    const data = await apiCall('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, password, role })
    });
    
    if (data.success) {
      currentUser = data.user;
      enrolledCourseIds = new Set();
      saveUser();
      showToast('Đăng ký thành công!', 'success');
      closeModal('register-modal');
      loadCourses();
      updateAuthUI();
    } else {
      showToast(data.message, 'error');
    }
  } catch (error) {
    showToast('Lỗi đăng ký', 'error');
  }
}

async function handleLogin(event) {
  event.preventDefault();
  
  const username = document.getElementById('login-username').value;
  const password = document.getElementById('login-password').value;
  
  try {
    const data = await apiCall('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    });
    
    if (data.success) {
      currentUser = data.user;
      saveUser();
      showToast(`Chào mừng ${data.user.username}!`, 'success');
      closeModal('login-modal');
      await refreshEnrolledCourses();
      loadCourses();
      updateAuthUI();
    } else {
      showToast(data.message, 'error');
    }
  } catch (error) {
    console.error('Login error:', error);
    showToast('Lỗi đăng nhập', 'error');
  }
}

function handleLogout() {
  currentUser = null;
  enrolledCourseIds = new Set();
  sessionStorage.removeItem('currentUser');
  showToast('Đã đăng xuất', 'success');
  updateAuthUI();
  
  document.getElementById('my-courses-section').style.display = 'none';
  document.getElementById('instructor-courses-section').style.display = 'none';
  
  loadCourses();
  toggleInstructorPanel();
}

function saveUser() {
  sessionStorage.setItem('currentUser', JSON.stringify(currentUser));
}

function restoreUser() {
  const saved = sessionStorage.getItem('currentUser');
  if (saved) {
    currentUser = JSON.parse(saved);
  }
}

async function buyCourse(courseId) {
  if (!currentUser) {
    showToast('Vui lòng đăng nhập để mua khóa học', 'warning');
    showLoginModal();
    return;
  }
  
  try {
    const purchaseData = await apiCall('/payment/purchase', {
      method: 'POST',
      body: JSON.stringify({
        userId: currentUser.user_id,
        courseId: courseId
      })
    });
    
    if (!purchaseData.success) {
      showToast(purchaseData.message, 'error');
      return;
    }
    
    showToast('Đang xử lý thanh toán...', 'success');
 
    setTimeout(async () => {
      try {
        const processData = await apiCall(`/payment/process/${purchaseData.payment.payment_id}`, {
          method: 'POST'
        });
        
        if (processData.success) {
          if (typeof processData.balance !== 'undefined') {
            currentUser.balance = processData.balance;
            saveUser();
            updateAuthUI();
          }
          await refreshEnrolledCourses();
          loadCourses();
          showToast('Thanh toán thành công! Bạn đã được ghi danh vào khóa học.', 'success');
          closeModal('course-detail-modal');
        } else {
          showToast('Thanh toán thất bại', 'error');
        }
      } catch (error) {
        showToast('Lỗi xử lý thanh toán', 'error');
      }
    }, 1500);
    
  } catch (error) {
    showToast('Lỗi mua khóa học', 'error');
  }
}

async function loadMyCourses() {
  if (!currentUser) {
    showToast('Vui lòng đăng nhập', 'warning');
    return;
  }
  
  try {
    const data = await apiCall(`/my-courses/${currentUser.user_id}`);
    
    if (data.success) {
      if (Array.isArray(data.courses)) {
        enrolledCourseIds = new Set(data.courses.map(c => Number(c.course_id)));
      }
      renderMyCourses(data.courses);
      
      document.getElementById('my-courses-section').style.display = 'block';
      document.getElementById('instructor-courses-section').style.display = 'none';
      document.getElementById('my-courses-section').scrollIntoView({ behavior: 'smooth' });

      loadCourses();
    }
  } catch (error) {
    showToast('Không thể tải khóa học của bạn', 'error');
  }
}

async function loadInstructorCourses() {
  if (!currentUser || currentUser.role !== 'instructor') {
    showToast('Chỉ giảng viên mới có thể quản lý khóa học', 'warning');
    return;
  }
  
  try {
    const data = await apiCall(`/instructor/courses/${currentUser.user_id}`);
    
    if (data.success) {
      renderInstructorCourses(data.courses);
      
      document.getElementById('instructor-courses-section').style.display = 'block';
      document.getElementById('my-courses-section').style.display = 'none';
      document.getElementById('instructor-courses-section').scrollIntoView({ behavior: 'smooth' });
    }
  } catch (error) {
    showToast('Không thể tải danh sách khóa học', 'error');
  }
}

function renderCourseList(courses) {
  const container = document.getElementById('course-list');
  
  let visibleCourses = courses;

  if (currentUser && enrolledCourseIds && enrolledCourseIds.size > 0) {
    visibleCourses = courses.filter(course => !enrolledCourseIds.has(Number(course.course_id)));
  }
  
  if (visibleCourses.length === 0) {
    container.innerHTML = '<p class="no-courses">Không tìm thấy khóa học nào.</p>';
    return;
  }
  
  const html = visibleCourses.map(course => {
    const isInstructor = currentUser && currentUser.role === 'instructor';
    
    return `
    <div class="course-card">
      <h3>${escapeHtml(course.title)}</h3>
      <div class="course-meta">
        <span> ${escapeHtml(course.instructor_name)}</span>
      </div>
      <span class="course-price">${formatPrice(course.price)}</span>
      <div class="course-actions">
        <button onclick="viewCourseDetail(${course.course_id})" class="btn btn-secondary">
          Xem chi tiết
        </button>
        ${!isInstructor ? `
          <button onclick="buyCourse(${course.course_id})" class="btn btn-primary">
            Mua ngay
          </button>
        ` : ''}
      </div>
    </div>
    `;
  }).join('');
  
  container.innerHTML = html;
}

function renderCourseDetail(course, isEnrolled = false, lessons = []) {
  const container = document.getElementById('course-detail-content');

  let resourcesHtml = '';

  if (lessons && lessons.length > 0) {
    resourcesHtml = `
      <div class="lessons-list">
        ${lessons.map((lesson, idx) => {
          if (!isEnrolled) {
            return `
              <div class="lesson-card lesson-locked">
                <h4>Chương ${idx + 1}: ${escapeHtml(lesson.title || 'Bài học')}</h4>
                <p class="lesson-locked-text">Mua khóa học để xem nội dung chương này.</p>
              </div>
            `;
          }

          const hasPdf = !!lesson.pdf_path;
          const hasYoutube = !!lesson.video_path && (lesson.video_path.includes('youtube.com') || lesson.video_path.includes('youtu.be'));
          const youtubeEmbedUrl = hasYoutube ? getYouTubeEmbedUrl(lesson.video_path) : null;

          return `
            <div class="lesson-card" id="lesson-card-${lesson.lesson_id}">
              <button type="button" class="lesson-toggle" onclick="toggleLessonContent(${lesson.lesson_id})">
                <span>Chương ${idx + 1}: ${escapeHtml(lesson.title || 'Bài học')}</span>
                <span class="lesson-toggle-icon">▶</span>
              </button>
              <div id="lesson-content-${lesson.lesson_id}" class="lesson-content-wrapper">
                ${lesson.content ? `<p>${escapeHtml(lesson.content)}</p>` : ''}
                ${hasPdf ? `
                  <div class="resource-row">
                    <strong>PDF:</strong>
                    <a href="${escapeHtml(lesson.pdf_path)}" target="_blank" class="btn btn-secondary">
                      Tải PDF
                    </a>
                  </div>
                ` : ''}
                ${hasYoutube && youtubeEmbedUrl ? `
                  <div class="video-wrapper">
                    <iframe 
                      width="100%" 
                      src="${escapeHtml(youtubeEmbedUrl)}" 
                      frameborder="0" 
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" 
                      allowfullscreen>
                    </iframe>
                  </div>
                ` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  } else {
    const pdfSection = course.intro_pdf_path ? `
      <div class="resource-row">
        <strong>Tài liệu PDF:</strong>
        <a href="${escapeHtml(course.intro_pdf_path)}" target="_blank" class="btn btn-secondary">
          Tải tài liệu
        </a>
      </div>
    ` : '';

    // Note: course.video_path is now used for intro video (free), not enrolled-only content
    // Enrolled-only content is in lessons
    resourcesHtml = pdfSection;
  }
  
  // Intro video (free to watch, no purchase needed)
  const hasIntroYoutube = course.video_path && (course.video_path.includes('youtube.com') || course.video_path.includes('youtu.be'));
  const introYoutubeEmbedUrl = hasIntroYoutube ? getYouTubeEmbedUrl(course.video_path) : null;
  const introVideoSection = hasIntroYoutube && introYoutubeEmbedUrl ? `
    <div class="intro-video-section">
      <h3>Video giới thiệu khóa học</h3>
      <div class="video-wrapper">
        <iframe 
          width="100%" 
          src="${escapeHtml(introYoutubeEmbedUrl)}" 
          frameborder="0" 
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" 
          allowfullscreen>
        </iframe>
      </div>
    </div>
  ` : '';

  const html = `
    <h1>${escapeHtml(course.title)}</h1>
    <div class="course-instructor">
      <strong>Giảng viên:</strong> ${escapeHtml(course.instructor_name)}
    </div>
    <div class="course-description">
      <h3>Mô tả khóa học</h3>
      <p>${escapeHtml(course.description)}</p>
    </div>
    ${introVideoSection}
    <div class="price-section">
      <span class="price-label">Giá:</span>
      <span class="price-value">${formatPrice(course.price)}</span>
    </div>
    <div class="course-resources-scroll">
      ${resourcesHtml}
    </div>
    ${currentUser && currentUser.role === 'instructor' ? `
      <div class="enrollment-stats">
        <p class="enrollment-count">
          <strong>Số lượng người đã mua:</strong> 
          <span class="count-value">${course.enrollment_count || 0}</span> học viên
        </p>
      </div>
    ` : isEnrolled ? `
      <button class="btn btn-primary btn-buy" onclick="buyCourse(${course.course_id})" disabled>
        Bạn đã sở hữu khóa học này
      </button>
    ` : `
      <button onclick="buyCourse(${course.course_id})" class="btn btn-primary btn-buy">
        Mua khóa học này
      </button>
    `}
  `;
  
  container.innerHTML = html;
}

function toggleLessonContent(lessonId) {
  const content = document.getElementById(`lesson-content-${lessonId}`);
  const card = document.getElementById(`lesson-card-${lessonId}`);
  if (!content) return;

  const isHidden = content.style.display === '' || content.style.display === 'none';
  content.style.display = isHidden ? 'block' : 'none';

  if (card) {
    if (isHidden) {
      card.classList.add('open');
    } else {
      card.classList.remove('open');
    }
  }
}

function renderMyCourses(courses) {
  const container = document.getElementById('my-courses');
  
  if (courses.length === 0) {
    container.innerHTML = '<p class="no-courses">Bạn chưa mua khóa học nào.</p>';
    return;
  }
  
  const html = courses.map(course => `
    <div class="course-card">
      <h3>${escapeHtml(course.title)}</h3>
      <div class="course-meta">
        <span> ${escapeHtml(course.instructor_name)}</span>
        <span> ${formatDate(course.enrolled_at)}</span>
      </div>
      <button onclick="viewCourseDetail(${course.course_id})" class="btn btn-primary btn-block">
        ▶ Học ngay
      </button>
    </div>
  `).join('');
  
  container.innerHTML = html;
}

function renderInstructorCourses(courses) {
  const container = document.getElementById('instructor-courses');
  
  if (courses.length === 0) {
    container.innerHTML = '<p class="no-courses">Bạn chưa tạo khóa học nào.</p>';
    return;
  }
  
  const html = courses.map(course => `
    <div class="course-card">
      <h3>${escapeHtml(course.title)}</h3>
      <div class="course-meta">
        <span>Giá: ${formatPrice(course.price)}</span>
        <span>${formatDate(course.created_at)}</span>
      </div>
      <div class="course-actions">
        <button onclick="editCourse(${course.course_id})" class="btn btn-secondary">
          Chỉnh sửa
        </button>
        <button onclick="viewCourseDetail(${course.course_id})" class="btn btn-primary">
          Xem chi tiết
        </button>
      </div>
    </div>
  `).join('');
  
  container.innerHTML = html;
}

function updateAuthUI() {
  const container = document.getElementById('auth-status');
  
  if (currentUser) {
    const badge = `
      <span class="role-badge ${currentUser.role === 'instructor' ? 'role-instructor' : 'role-student'}">
        ${currentUser.role === 'instructor' ? 'Giảng viên' : 'Học viên'}
      </span>
    `;
    const coursesButton = currentUser.role === 'instructor' 
      ? `<button onclick="loadInstructorCourses()" class="btn btn-secondary">Quản lý khóa học</button>`
      : `<button onclick="loadMyCourses()" class="btn btn-secondary">Khóa học của tôi</button>`;
    
    container.innerHTML = `
      <span style="color: #64748b; margin-right: 10px;">
        Xin chào, <strong>${escapeHtml(currentUser.username)}</strong>
      </span>
      ${badge}
      <button onclick="showWalletModal()" class="btn btn-outline">
        Ví: ${formatPrice(getCurrentBalance())}
      </button>
      ${coursesButton}
      <button onclick="handleLogout()" class="btn btn-outline">
        Đăng xuất
      </button>
    `;
  } else {
    container.innerHTML = `
      <button onclick="showLoginModal()" class="btn btn-outline">Đăng nhập</button>
      <button onclick="showRegisterModal()" class="btn btn-primary">Đăng ký</button>
    `;
  }
  
  toggleInstructorPanel();
}

function showModal(modalId) {
  const modal = document.getElementById(modalId);
  modal.classList.add('show');
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  modal.classList.remove('show');
}

function showLoginModal() {
  showModal('login-modal');
}

function showRegisterModal() {
  showModal('register-modal');
}

function showWalletModal() {
  if (!currentUser) {
    showToast('Vui lòng đăng nhập để xem ví', 'warning');
    return;
  }
  updateWalletBalanceUI();
  showModal('wallet-modal');
}

function showToast(message, type = 'success') {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.className = `toast ${type} show`;
  
  setTimeout(() => {
    toast.classList.remove('show');
  }, 3000);
}

function updateWalletBalanceUI() {
  const el = document.getElementById('wallet-balance');
  if (!el || !currentUser) return;
  el.textContent = formatPrice(getCurrentBalance());
}

function formatPrice(price) {
  return new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND'
  }).format(price);
}

function formatDate(dateString) {
  return new Date(dateString).toLocaleDateString('vi-VN');
}

function getCurrentBalance() {
  if (!currentUser || currentUser.balance == null) return 0;
  const value = Number(currentUser.balance);
  return Number.isNaN(value) ? 0 : value;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function getYouTubeEmbedUrl(url) {
  if (!url) return null;
  
  // Handle different YouTube URL formats
  let videoId = null;
  
  // Standard format: https://www.youtube.com/watch?v=VIDEO_ID
  const match1 = url.match(/[?&]v=([^&#]+)/);
  if (match1) {
    videoId = match1[1];
  } else {
    // Short format: https://youtu.be/VIDEO_ID
    const match2 = url.match(/youtu\.be\/([^?&#]+)/);
    if (match2) {
      videoId = match2[1];
    } else {
      // Embed format: https://www.youtube.com/embed/VIDEO_ID
      const match3 = url.match(/embed\/([^?&#]+)/);
      if (match3) {
        videoId = match3[1];
      }
    }
  }
  
  if (!videoId) return null;
  
  return `https://www.youtube.com/embed/${videoId}`;
}

function setupEventListeners() {
 
  const searchInput = document.getElementById('search-input');
  let searchTimeout;
  
  searchInput.addEventListener('input', (e) => {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
      searchCourses(e.target.value);
    }, 500);
  });
  
  window.addEventListener('click', (e) => {
    if (e.target.classList.contains('modal')) {
      e.target.classList.remove('show');
    }
  });
}

function showForgotModal() {
  showModal('forgot-modal');
}

function showResetModal(prefillToken) {
  if (prefillToken) {
    const tokenInput = document.getElementById('reset-token');
    if (tokenInput) tokenInput.value = prefillToken;
  }
  showModal('reset-modal');
}

async function handleForgotPassword(event) {
  event.preventDefault();
  const username = document.getElementById('forgot-username').value;
  try {
    const data = await apiCall('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ username })
    });

    if (data.success) {
      showToast('Yêu cầu đặt lại mật khẩu đã được tạo. Token được trả về trong ứng dụng (demo).', 'success');
      closeModal('forgot-modal');
      
      showResetModal(data.token);
    } else {
      showToast(data.message || 'Không thể gửi yêu cầu', 'error');
    }
  } catch (error) {
    showToast('Lỗi khi gửi yêu cầu', 'error');
  }
}

async function handleResetPassword(event) {
  event.preventDefault();
  const token = document.getElementById('reset-token').value;
  const newPassword = document.getElementById('reset-password').value;
  try {
    const data = await apiCall('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, newPassword })
    });

    if (data.success) {
      showToast('Mật khẩu đã được đặt lại. Vui lòng đăng nhập bằng mật khẩu mới.', 'success');
      closeModal('reset-modal');
      showLoginModal();
    } else {
      showToast(data.message || 'Không thể đặt lại mật khẩu', 'error');
    }
  } catch (error) {
    showToast('Lỗi khi đặt lại mật khẩu', 'error');
  }
}

function toggleInstructorPanel() {
  const wrapper = document.getElementById('instructor-panel-wrapper');
  const panel = document.getElementById('instructor-panel');
  if (!panel || !wrapper) return;
  if (currentUser && currentUser.role === 'instructor') {
    wrapper.style.display = 'block';
    panel.classList.add('hidden');
  } else {
    wrapper.style.display = 'none';
    panel.style.display = 'none';
    panel.classList.add('hidden');
  }
}

function toggleInstructorPanelVisibility() {
  const panel = document.getElementById('instructor-panel');
  const toggleIcon = document.getElementById('toggle-instructor-text');
  if (!panel || !toggleIcon) return;
  
  const isHidden = panel.classList.contains('hidden') || panel.style.display === 'none';
  
  if (isHidden) {
    panel.classList.remove('hidden');
    panel.style.display = 'block';
    toggleIcon.textContent = '▲';
    const container = document.getElementById('lessons-container');
    if (container && container.querySelectorAll('.lesson-item').length === 0) {
      addLesson();
    }
  } else {
    panel.classList.add('hidden');
    panel.style.display = 'none';
    toggleIcon.textContent = '▼';
  }
}

function setupCreateCourseForm() {
  const form = document.getElementById('create-course-form');
  if (!form) return;
  form.addEventListener('submit', handleCreateCourse);

  const container = document.getElementById('lessons-container');
  if (container && container.querySelectorAll('.lesson-item').length === 0) {
    addLesson();
  }
}

async function handleCreateCourse(event) {
  event.preventDefault();
  if (!currentUser || currentUser.role !== 'instructor') {
    showToast('Chỉ giảng viên mới có thể tạo khóa học', 'error');
    return;
  }

  const title = document.getElementById('create-title').value.trim();
  const description = document.getElementById('create-description').value.trim();
  const price = document.getElementById('create-price').value;
  const introYoutubeUrl = document.getElementById('create-intro-youtube').value.trim();

  if (!title || !description) {
    showToast('Vui lòng nhập đầy đủ tên và mô tả khóa học', 'warning');
    return;
  }

  const formData = new FormData();
  formData.append('title', title);
  formData.append('description', description);
  formData.append('price', price);
  formData.append('instructorId', currentUser.user_id);
  if (introYoutubeUrl) {
    formData.append('introYoutubeUrl', introYoutubeUrl);
  }

  const lessonsMeta = [];
  const lessonEls = document.querySelectorAll('.lesson-item');

  lessonEls.forEach((item, orderIndex) => {
    const idx = parseInt(item.dataset.index || String(orderIndex), 10);
    const titleInput = item.querySelector('.lesson-title');
    const contentInput = item.querySelector('.lesson-content');
    const pdfInput = item.querySelector('.lesson-pdf');
    const youtubeInput = item.querySelector('.lesson-youtube-url');

    if (!titleInput || !contentInput || !pdfInput || !youtubeInput) return;

    const lessonTitle = titleInput.value.trim();
    const lessonContent = contentInput.value.trim();
    const pdfFile = pdfInput.files[0];
    const youtubeUrl = youtubeInput.value.trim();

    if (!lessonTitle && !lessonContent && !pdfFile && !youtubeUrl) {
      return;
    }

    lessonsMeta.push({
      index: idx,
      title: lessonTitle,
      content: lessonContent,
      youtubeUrl: youtubeUrl
    });

    if (pdfFile) {
      formData.append(`lessonPdf_${idx}`, pdfFile);
    }

    if (youtubeUrl) {
      formData.append(`lessonYoutube_${idx}`, youtubeUrl);
    }
  });

  formData.append('lessonsMeta', JSON.stringify(lessonsMeta));

  try {
    const response = await fetch(`${API_URL}/courses`, {
      method: 'POST',
      body: formData
    });
    const data = await response.json();
    if (data.success) {
      showToast('Đã tạo khóa học mới', 'success');
      event.target.reset();
      loadCourses();
      if (currentUser && currentUser.role === 'instructor') {
        loadInstructorCourses();
      }
    } else {
      showToast(data.message || 'Không thể tạo khóa học', 'error');
    }
  } catch (error) {
    console.error('Create course error:', error);
    showToast('Lỗi khi tạo khóa học', 'error');
  }
}

async function handleTopup(event) {
  event.preventDefault();

  if (!currentUser) {
    showToast('Vui lòng đăng nhập để nạp tiền', 'warning');
    return;
  }

  const amountInput = document.getElementById('topup-amount');
  const amount = Number(amountInput.value);

  if (Number.isNaN(amount) || amount <= 0) {
    showToast('Số tiền nạp không hợp lệ', 'warning');
    return;
  }

  try {
    const data = await apiCall('/wallet/topup', {
      method: 'POST',
      body: JSON.stringify({
        userId: currentUser.user_id,
        amount
      })
    });

    if (data.success) {
      currentUser.balance = data.balance;
      saveUser();
      updateAuthUI();
      updateWalletBalanceUI();
      showToast('Nạp tiền thành công', 'success');
      event.target.reset();
    } else {
      showToast(data.message || 'Không thể nạp tiền', 'error');
    }
  } catch (error) {
    console.error('Topup error:', error);
    showToast('Lỗi khi nạp tiền', 'error');
  }
}

function addLesson() {
  const container = document.getElementById('lessons-container');
  if (!container) return;

  const idx = lessonIndexCounter++;

  const wrapper = document.createElement('div');
  wrapper.className = 'lesson-item';
  wrapper.dataset.index = String(idx);

  wrapper.innerHTML = `
    <div class="lesson-header">
      <h4>Chương mới</h4>
      <button type="button" class="btn btn-outline btn-sm lesson-remove-btn" onclick="removeLesson(this)">
        Xóa
      </button>
    </div>
    <div class="form-row">
      <div class="form-group">
        <label>Tiêu đề chương:</label>
        <input type="text" class="lesson-title">
      </div>
    </div>
    <div class="form-group">
      <label>Nội dung (text, tùy chọn):</label>
      <textarea rows="3" class="lesson-content"></textarea>
    </div>
    <div class="form-row">
      <div class="form-group">
        <label>PDF (tùy chọn):</label>
        <input type="file" class="lesson-pdf" accept="application/pdf">
      </div>
      <div class="form-group">
        <label>YouTube URL (tùy chọn):</label>
        <input type="text" class="lesson-youtube-url" placeholder="https://www.youtube.com/watch?v=... hoặc https://youtu.be/...">
        <small style="color: #64748b; font-size: 12px;">Nhập link YouTube để nhúng video vào khóa học</small>
      </div>
    </div>
  `;

  container.appendChild(wrapper);
}

function removeLesson(button) {
  const item = button.closest('.lesson-item');
  if (!item) return;
  const container = document.getElementById('lessons-container');
  if (!container) return;

  container.removeChild(item);
}

let editingCourseId = null;
let editLessonIndexCounter = 0;

async function editCourse(courseId) {
  if (!currentUser || currentUser.role !== 'instructor') {
    showToast('Chỉ giảng viên mới có thể chỉnh sửa khóa học', 'error');
    return;
  }

  try {
    const data = await apiCall(`/courses/${courseId}`);
    
    if (!data.success || !data.course) {
      showToast('Không tìm thấy khóa học', 'error');
      return;
    }

    const course = data.course;
    const lessons = Array.isArray(data.lessons) ? data.lessons : [];

    if (course.instructor_id !== currentUser.user_id) {
      showToast('Bạn không có quyền chỉnh sửa khóa học này', 'error');
      return;
    }

    editingCourseId = courseId;
    editLessonIndexCounter = 0;

    document.getElementById('edit-title').value = course.title || '';
    document.getElementById('edit-description').value = course.description || '';
    document.getElementById('edit-price').value = course.price || 0;
    
    // Set intro YouTube URL if exists
    const editIntroYoutubeInput = document.getElementById('edit-intro-youtube');
    if (editIntroYoutubeInput) {
      const currentYoutubeUrl = course.video_path && (course.video_path.includes('youtube.com') || course.video_path.includes('youtu.be'))
        ? course.video_path : '';
      editIntroYoutubeInput.value = currentYoutubeUrl;
    }

    const container = document.getElementById('edit-lessons-container');
    container.innerHTML = '';

    lessons.forEach((lesson, idx) => {
      addEditLesson(lesson, idx);
    });

    if (lessons.length === 0) {
      addEditLesson();
    }

    const form = document.getElementById('edit-course-form');
    if (!form.onSubmitSet) {
      form.addEventListener('submit', handleEditCourse);
      form.onSubmitSet = true;
    }

    showModal('edit-course-modal');
  } catch (error) {
    console.error('Edit course error:', error);
    showToast('Lỗi khi tải thông tin khóa học', 'error');
  }
}

function addEditLesson(lesson = null, orderIndex = null) {
  const container = document.getElementById('edit-lessons-container');
  if (!container) return;

  const idx = lesson ? lesson.lesson_id : editLessonIndexCounter++;
  const wrapper = document.createElement('div');
  wrapper.className = 'lesson-item';
  wrapper.dataset.index = String(idx);
  wrapper.dataset.lessonId = lesson ? String(lesson.lesson_id) : '';

  const currentYoutubeUrl = lesson && lesson.video_path && lesson.video_path.includes('youtube.com') || lesson.video_path && lesson.video_path.includes('youtu.be') 
    ? lesson.video_path : '';
    
  wrapper.innerHTML = `
    <div class="lesson-header">
      <h4>${lesson ? `Chương ${(orderIndex || 0) + 1}` : 'Chương mới'}</h4>
      <button type="button" class="btn btn-outline btn-sm lesson-remove-btn" onclick="removeEditLesson(this)">
        Xóa
      </button>
    </div>
    <div class="form-row">
      <div class="form-group">
        <label>Tiêu đề chương:</label>
        <input type="text" class="lesson-title" value="${lesson ? escapeHtml(lesson.title || '') : ''}">
      </div>
    </div>
    <div class="form-group">
      <label>Nội dung (text, tùy chọn):</label>
      <textarea rows="3" class="lesson-content">${lesson ? escapeHtml(lesson.content || '') : ''}</textarea>
    </div>
    ${lesson ? `
      <div class="form-group">
        <small style="color: #64748b;">
          ${lesson.pdf_path ? `PDF hiện tại: <a href="${escapeHtml(lesson.pdf_path)}" target="_blank">Xem</a>` : 'Chưa có PDF'}
          ${currentYoutubeUrl ? ` | YouTube hiện tại: <a href="${escapeHtml(currentYoutubeUrl)}" target="_blank">Xem</a>` : ' | Chưa có video YouTube'}
        </small>
      </div>
    ` : ''}
    <div class="form-row">
      <div class="form-group">
        <label>PDF (tùy chọn, để trống nếu giữ nguyên):</label>
        <input type="file" class="lesson-pdf" accept="application/pdf">
      </div>
      <div class="form-group">
        <label>YouTube URL (tùy chọn):</label>
        <input type="text" class="lesson-youtube-url" placeholder="https://www.youtube.com/watch?v=... hoặc https://youtu.be/..." value="${currentYoutubeUrl ? escapeHtml(currentYoutubeUrl) : ''}">
        <small style="color: #64748b; font-size: 12px;">Nhập link YouTube để nhúng video vào khóa học</small>
      </div>
    </div>
  `;

  container.appendChild(wrapper);
}

function removeEditLesson(button) {
  const item = button.closest('.lesson-item');
  if (!item) return;
  const container = document.getElementById('edit-lessons-container');
  if (!container) return;

  container.removeChild(item);
}

async function handleEditCourse(event) {
  event.preventDefault();
  if (!currentUser || currentUser.role !== 'instructor' || !editingCourseId) {
    showToast('Không thể chỉnh sửa khóa học', 'error');
    return;
  }

  const title = document.getElementById('edit-title').value.trim();
  const description = document.getElementById('edit-description').value.trim();
  const price = document.getElementById('edit-price').value;
  const introYoutubeUrl = document.getElementById('edit-intro-youtube').value.trim();

  if (!title || !description) {
    showToast('Vui lòng nhập đầy đủ tên và mô tả khóa học', 'warning');
    return;
  }

  const formData = new FormData();
  formData.append('title', title);
  formData.append('description', description);
  formData.append('price', price);
  if (introYoutubeUrl) {
    formData.append('introYoutubeUrl', introYoutubeUrl);
  } else {
    // If empty, send empty string to clear it
    formData.append('introYoutubeUrl', '');
  }

  const lessonsMeta = [];
  const lessonEls = document.querySelectorAll('#edit-lessons-container .lesson-item');

  lessonEls.forEach((item, orderIndex) => {
    const idx = item.dataset.index;
    const lessonId = item.dataset.lessonId;
    const titleInput = item.querySelector('.lesson-title');
    const contentInput = item.querySelector('.lesson-content');
    const pdfInput = item.querySelector('.lesson-pdf');
    const youtubeInput = item.querySelector('.lesson-youtube-url');

    if (!titleInput || !contentInput || !pdfInput || !youtubeInput) return;

    const lessonTitle = titleInput.value.trim();
    const lessonContent = contentInput.value.trim();
    const pdfFile = pdfInput.files[0];
    const youtubeUrl = youtubeInput.value.trim();

    if (!lessonTitle && !lessonContent && !pdfFile && !youtubeUrl && !lessonId) {
      return;
    }

    lessonsMeta.push({
      index: idx,
      lessonId: lessonId || null,
      title: lessonTitle,
      content: lessonContent,
      youtubeUrl: youtubeUrl
    });

    if (pdfFile) {
      formData.append(`lessonPdf_${idx}`, pdfFile);
    }

    if (youtubeUrl) {
      formData.append(`lessonYoutube_${idx}`, youtubeUrl);
    }
  });

  formData.append('lessonsMeta', JSON.stringify(lessonsMeta));

  try {
    const response = await fetch(`${API_URL}/courses/${editingCourseId}`, {
      method: 'PUT',
      body: formData
    });
    const data = await response.json();
    if (data.success) {
      showToast('Đã cập nhật khóa học', 'success');
      closeModal('edit-course-modal');
      editingCourseId = null;
      loadInstructorCourses();
      loadCourses();
    } else {
      showToast(data.message || 'Không thể cập nhật khóa học', 'error');
    }
  } catch (error) {
    console.error('Edit course error:', error);
    showToast('Lỗi khi cập nhật khóa học', 'error');
  }
}