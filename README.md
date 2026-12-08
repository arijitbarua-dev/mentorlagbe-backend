# 🎓 MentorLagbe Backend

### Connecting Students with the Right Tutors.

**MentorLagbe Backend** is the REST API server powering MentorLagbe, a modern online tutoring and mentorship platform designed to connect students with qualified tutors. Built with Node.js, Express.js, and MongoDB, it handles user authentication, tuition listings, student applications, bookmarking, and secure payment processing.

The backend provides the core business logic and data management that enable students, tutors, and administrators to interact seamlessly through the MentorLagbe platform.

---

## ✨ Key Features

- **🔐 Authentication & Role-Based Authorization** — Securely validate user sessions and protect API endpoints with role-based access for students, tutors, and administrators.
- **📚 Tuition Listing Management** — Allow tutors to create, manage, and publish tuition advertisements with subject, class level, location, schedule, and fee information. Support administrative approval workflows.
- **📝 Student Applications** — Enable students to apply for tuition opportunities, prevent duplicate applications, and allow tutors to accept or reject applications.
- **🔖 Bookmark & Subscription Management** — Let students save tuition listings and provide Free and Pro subscription plans with role-based usage limits.
- **💳 Stripe Payment Integration** — Handle tuition application payments and Pro plan purchases through Stripe Checkout, with payment session tracking and verification.

---

## 🛠️ Technologies Used

| Technology | Purpose |
|---|---|
| **Node.js** | Server-side JavaScript runtime |
| **Express.js** | REST API development and request handling |
| **MongoDB** | NoSQL database for users, tuition listings, applications, and payments |
| **MongoDB Native Driver** | Database connectivity and CRUD operations |
| **Stripe** | Payment processing and checkout sessions |
| **Better Auth** | User authentication and session integration |
| **CORS** | Cross-origin resource sharing |
| **dotenv** | Environment variable management |

---

## 🚀 Getting Started

Follow these instructions to run the backend locally.

### Prerequisites

Make sure you have installed:

- [Node.js](https://nodejs.org/)
- npm
- [MongoDB Atlas](https://www.mongodb.com/atlas) account or a MongoDB instance
- [Stripe](https://stripe.com/) account for payment integration
- Git

### Installation

**1. Clone the repository**

```bash
git clone https://github.com/arijitbarua-dev/mentorlagbe-backend.git
```

**2. Navigate to the project directory**

```bash
cd mentorlagbe-backend
```

**3. Install dependencies**

```bash
npm install
```

**4. Configure environment variables**

Create a `.env` file in the project root:

```env
PORT=5000
MONGODB_URL=your_mongodb_connection_string
STRIPE_SECRET_KEY=your_stripe_secret_key
CLIENT_URL=your_frontend_application_url
```

Replace the placeholder values with your actual configuration. Never commit your `.env` file or expose secret API keys in your repository.

**5. Start the backend server**

```bash
node index.js
```

The server will run on the port specified in your environment configuration.

---

## 🗄️ Database Collections

The application uses MongoDB with a database named `MentorLagbe`.

| Collection | Description |
|---|---|
| `user` | Stores user profile and account information |
| `session` | Stores authentication session information |
| `tutions` | Stores tutor-created tuition listings |
| `applications` | Stores student applications and their statuses |
| `payments` | Stores payment and checkout session records |
| `bookmarks` | Stores students' bookmarked tuition listings |
| `uploads` | Stores uploaded image data |

---

## 💳 Subscription Plans

MentorLagbe supports Free and Pro plans with different usage limits.

| Account Type | Free Plan | Pro Plan |
|---|---|---|
| **Tutor** | Up to 2 tuition posts | Unlimited tuition posts |
| **Student** | Up to 5 bookmarks | Unlimited bookmarks |

Pro subscriptions are integrated with Stripe Checkout.

---

## 🔗 Related Project

**MentorLagbe Frontend:** [MentorLagbe](https://github.com/arijitbarua-dev/MentorLagbe)

This backend works alongside the MentorLagbe frontend to deliver a complete tutoring and mentorship platform experience.

---

## 👨‍💻 Developer

**Arijit Barua Turza**

- GitHub: [@arijitbarua-dev](https://github.com/arijitbarua-dev)
- Backend Repository: [MentorLagbe Backend](https://github.com/arijitbarua-dev/mentorlagbe-backend)

---

<p align="center">
  <strong>🎓 MentorLagbe — Learn Better. Teach Better. Grow Together.</strong>
</p>
